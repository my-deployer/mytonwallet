// Touch ID key material in the data protection keychain, released by macOS only after it has checked
// the user's presence itself. Loaded into the main process, whose entitlements name the access group.

#include <node_api.h>
#include <stdlib.h>
#include <string.h>

#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>

static NSString *const SERVICE = @"Touch ID key material";
static NSString *const AVAILABILITY_PROBE_ACCOUNT = @"availability-probe";

#define CHECK(env, call)                                     \
  do {                                                       \
    if ((call) != napi_ok) {                                 \
      napi_throw_error((env), NULL, "Keychain: N-API call failed"); \
      return NULL;                                           \
    }                                                        \
  } while (0)

static NSMutableDictionary *BuildQuery(NSString *account) {
  return [@{
    (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService: SERVICE,
    (__bridge id)kSecAttrAccount: account,
    (__bridge id)kSecUseDataProtectionKeychain: @YES,
  } mutableCopy];
}

static char *ReadString(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, NULL, 0, &length) != napi_ok) {
    napi_throw_type_error(env, NULL, "Keychain: expected a string");
    return NULL;
  }

  char *buffer = malloc(length + 1);
  if (!buffer || napi_get_value_string_utf8(env, value, buffer, length + 1, &length) != napi_ok) {
    free(buffer);
    napi_throw_error(env, NULL, "Keychain: cannot read a string");
    return NULL;
  }
  return buffer;
}

static void ThrowStatus(napi_env env, const char *operation, OSStatus status) {
  char message[96];
  snprintf(message, sizeof(message), "Keychain: %s failed with OSStatus %d", operation, (int)status);
  napi_throw_error(env, NULL, message);
}

static const char *DescribeReadStatus(OSStatus status) {
  switch (status) {
    case errSecSuccess:
      return "ok";
    case errSecItemNotFound:
      return "missing";
    case errSecUserCanceled:
      return "cancelled";
    case errSecAuthFailed:
      return "failed";
    case errSecMissingEntitlement:
    case errSecNotAvailable:
      return "unavailable";
    default:
      return "error";
  }
}

// Nothing is ever stored under the probe account. A lookup answers "not found" even to a program
// without the access group entitlement, while a delete answers it with `errSecMissingEntitlement`.
static napi_value IsAvailable(napi_env env, napi_callback_info info) {
  OSStatus status;
  @autoreleasepool {
    status = SecItemDelete((__bridge CFDictionaryRef)BuildQuery(AVAILABILITY_PROBE_ACCOUNT));
  }

  napi_value result;
  CHECK(env, napi_get_boolean(env, status == errSecItemNotFound || status == errSecSuccess, &result));
  return result;
}

static napi_value Store(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  CHECK(env, napi_get_cb_info(env, info, &argc, argv, NULL, NULL));

  bool isBuffer = false;
  CHECK(env, napi_is_buffer(env, argv[1], &isBuffer));
  if (argc < 2 || !isBuffer) {
    napi_throw_type_error(env, NULL, "Keychain: expected an account and a buffer");
    return NULL;
  }

  char *account = ReadString(env, argv[0]);
  if (!account) return NULL;

  void *bytes = NULL;
  size_t length = 0;
  if (napi_get_buffer_info(env, argv[1], &bytes, &length) != napi_ok) {
    free(account);
    napi_throw_error(env, NULL, "Keychain: N-API call failed");
    return NULL;
  }

  OSStatus status;
  @autoreleasepool {
    // On a Mac with Touch ID, even locked out or with no finger yet, neither the Mac password nor a finger
    // enrolled later stands in for it; the wallet passcode does. Macs without Touch ID take the Mac password.
    LAContext *context = [LAContext new];
    [context canEvaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics error:NULL];
    BOOL hasTouchId = context.biometryType == LABiometryTypeTouchID;
    SecAccessControlCreateFlags flags = hasTouchId
      ? kSecAccessControlBiometryCurrentSet
      : kSecAccessControlUserPresence;
    CFErrorRef error = NULL;
    SecAccessControlRef accessControl = SecAccessControlCreateWithFlags(
      kCFAllocatorDefault, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, flags, &error
    );
    if (!accessControl) {
      if (error) CFRelease(error);
      free(account);
      napi_throw_error(env, NULL, "Keychain: cannot create the access control");
      return NULL;
    }

    NSMutableDictionary *query = BuildQuery([NSString stringWithUTF8String:account]);
    SecItemDelete((__bridge CFDictionaryRef)query);

    query[(__bridge id)kSecAttrAccessControl] = (__bridge id)accessControl;
    query[(__bridge id)kSecValueData] = [NSData dataWithBytes:bytes length:length];
    status = SecItemAdd((__bridge CFDictionaryRef)query, NULL);
    CFRelease(accessControl);
  }

  free(account);

  if (status != errSecSuccess) {
    ThrowStatus(env, "store", status);
  }

  return NULL;
}

static napi_value Remove(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  CHECK(env, napi_get_cb_info(env, info, &argc, argv, NULL, NULL));

  char *account = argc ? ReadString(env, argv[0]) : NULL;
  if (!account) return NULL;

  OSStatus status;
  @autoreleasepool {
    status = SecItemDelete((__bridge CFDictionaryRef)BuildQuery([NSString stringWithUTF8String:account]));
  }

  free(account);

  if (status != errSecSuccess && status != errSecItemNotFound) {
    ThrowStatus(env, "remove", status);
  }

  return NULL;
}

typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  char *account;
  char *reason;
  OSStatus status;
  CFDataRef data;
} ReadJob;

// Runs off the JS thread: the call blocks until the user answers the system prompt
static void ExecuteRead(napi_env env, void *rawJob) {
  ReadJob *job = rawJob;

  @autoreleasepool {
    LAContext *context = [LAContext new];
    context.localizedReason = [NSString stringWithUTF8String:job->reason];

    NSMutableDictionary *query = BuildQuery([NSString stringWithUTF8String:job->account]);
    query[(__bridge id)kSecReturnData] = @YES;
    query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
    query[(__bridge id)kSecUseAuthenticationContext] = context;

    CFTypeRef result = NULL;
    job->status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    job->data = job->status == errSecSuccess ? (CFDataRef)result : NULL;
    if (job->status != errSecSuccess && result) CFRelease(result);
  }
}

static void FreeReadJob(ReadJob *job) {
  if (job->data) CFRelease(job->data);
  free(job->account);
  free(job->reason);
  free(job);
}

static void CompleteRead(napi_env env, napi_status workStatus, void *rawJob) {
  ReadJob *job = rawJob;
  napi_value result, status;

  napi_create_object(env, &result);
  napi_create_string_utf8(
    env, workStatus == napi_ok ? DescribeReadStatus(job->status) : "error", NAPI_AUTO_LENGTH, &status
  );
  napi_set_named_property(env, result, "status", status);

  if (workStatus == napi_ok && job->data) {
    napi_value data;
    napi_create_buffer_copy(env, CFDataGetLength(job->data), CFDataGetBytePtr(job->data), NULL, &data);
    napi_set_named_property(env, result, "data", data);
  }

  napi_resolve_deferred(env, job->deferred, result);
  napi_delete_async_work(env, job->work);
  FreeReadJob(job);
}

static napi_value Read(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  CHECK(env, napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  if (argc < 2) {
    napi_throw_type_error(env, NULL, "Keychain: expected an account and a reason");
    return NULL;
  }

  char *account = ReadString(env, argv[0]);
  if (!account) return NULL;

  char *reason = ReadString(env, argv[1]);
  if (!reason) {
    free(account);
    return NULL;
  }

  ReadJob *job = calloc(1, sizeof(ReadJob));
  if (!job) {
    free(account);
    free(reason);
    napi_throw_error(env, NULL, "Keychain: out of memory");
    return NULL;
  }
  job->account = account;
  job->reason = reason;

  napi_value promise, name;
  if (
    napi_create_string_utf8(env, "KeychainRead", NAPI_AUTO_LENGTH, &name) != napi_ok
    || napi_create_async_work(env, NULL, name, ExecuteRead, CompleteRead, job, &job->work) != napi_ok
  ) {
    FreeReadJob(job);
    napi_throw_error(env, NULL, "Keychain: N-API call failed");
    return NULL;
  }
  if (
    napi_create_promise(env, &job->deferred, &promise) != napi_ok
    || napi_queue_async_work(env, job->work) != napi_ok
  ) {
    napi_delete_async_work(env, job->work);
    FreeReadJob(job);
    napi_throw_error(env, NULL, "Keychain: N-API call failed");
    return NULL;
  }

  return promise;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
    { "isAvailable", NULL, IsAvailable, NULL, NULL, NULL, napi_enumerable, NULL },
    { "store", NULL, Store, NULL, NULL, NULL, napi_enumerable, NULL },
    { "read", NULL, Read, NULL, NULL, NULL, napi_enumerable, NULL },
    { "remove", NULL, Remove, NULL, NULL, NULL, napi_enumerable, NULL },
  };
  CHECK(env, napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties));

  return exports;
}

NAPI_MODULE(keychain, Init)

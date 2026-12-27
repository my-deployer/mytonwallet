# Each ABI has its own Ninja build, but the source checkout and Rust toolchain are shared.
file(LOCK "${CMAKE_CURRENT_LIST_DIR}/.build/android-build.lock" TIMEOUT 600)
execute_process(
    COMMAND bash "${CMAKE_CURRENT_LIST_DIR}/build.sh" "${ABI}" "${ENGINE}"
    RESULT_VARIABLE result
)
if(NOT result STREQUAL "0")
    message(FATAL_ERROR "Failed to build dictation for ${ABI}: ${result}")
endif()

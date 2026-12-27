export function mockRoundTrip() {
  return {
    encryptPassword: jest.fn((password: string) => Promise.resolve(`encrypted:${password}`)),
    decryptPassword: jest.fn((encrypted: string) => Promise.resolve(encrypted.replace(/^encrypted:/, ''))),
  };
}

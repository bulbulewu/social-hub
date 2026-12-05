// Ambient JSON import for the repo-root release file used in tests
// (this package has no @types/node, so node:fs cannot be used here).
declare module "*.json" {
  const value: unknown;
  export default value;
}

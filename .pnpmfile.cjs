// typescript-eslint reads types through TypeScript's JS API, which TypeScript 7 (the
// `typescript` that `pnpm typecheck` runs) no longer has; it supports only TypeScript <6.1.
// Each of its packages that loads `typescript` gets 6.0 of its own as a dependency, in place of
// the peer it would share with the app's TypeScript 7.
const LINT_TYPESCRIPT = "6.0.3";

function readPackage(pkg) {
  const isTypescriptEslint =
    pkg.name === "typescript-eslint" ||
    pkg.name === "ts-api-utils" ||
    pkg.name.startsWith("@typescript-eslint/");
  if (isTypescriptEslint && pkg.peerDependencies?.typescript) {
    delete pkg.peerDependencies.typescript;
    if (pkg.peerDependenciesMeta) delete pkg.peerDependenciesMeta.typescript;
    pkg.dependencies = { ...pkg.dependencies, typescript: LINT_TYPESCRIPT };
  }
  return pkg;
}

module.exports = { hooks: { readPackage } };

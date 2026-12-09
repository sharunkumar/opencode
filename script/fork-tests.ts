import { dirname, join } from "path"

/** Runs the fork's tests: the commands in `fork-tests.json` for the package this runs in. */
const root = dirname(import.meta.dir)
const config = (await Bun.file(join(root, "script", "fork-tests.json")).json()) as Record<string, string[][]>
const directory = Object.keys(config).find((entry) => join(root, entry) === process.cwd())
if (directory === undefined) {
  console.error(`fork-tests: no entry for ${process.cwd()} in script/fork-tests.json`)
  process.exit(1)
}
for (const argv of config[directory]) {
  const result = Bun.spawnSync(["bun", ...argv], { cwd: process.cwd(), stdio: ["inherit", "inherit", "inherit"] })
  if (result.exitCode !== 0) process.exit(result.exitCode ?? 1)
}

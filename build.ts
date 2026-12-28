import { cp, mkdir, rm } from "node:fs/promises"

// Builds the Light Lab page into ./dist.
// The optics renderer is prebuilt wasm in ./wasm/photo.wasm (sources in ./optics).
const root = new URL(".", import.meta.url).pathname
const out = root + "dist"
const wasmSrc = root + "wasm/photo.wasm"
const fonts = root + "fonts/"

await rm(out, { recursive: true, force: true })
await mkdir(out + "/fonts", { recursive: true })

const wasm = await Bun.file(wasmSrc).arrayBuffer()
const rev = Bun.hash(wasm).toString(36)

const result = await Bun.build({
  entrypoints: [root + "app.tsx"],
  outdir: out,
  naming: "app.js",
  minify: !process.env.WATCH,
  target: "browser",
  define: { __PHOTO_REV__: JSON.stringify(rev), "process.env.NODE_ENV": JSON.stringify("production") },
})
if (!result.success) {
  for (const log of result.logs) console.error(log)
  process.exit(1)
}

await Bun.write(out + "/photo.wasm", wasm)
for (const font of ["openmono-kinky-400.woff2", "openmono-brand-700.woff2", "openmono-cond-500.woff2", "openmono-brand-500.woff2"]) {
  await cp(fonts + font, out + "/fonts/" + font)
}
await cp(root + "lab.css", out + "/lab.css")
await cp(root + "index.html", out + "/index.html")

console.log(`built light-lab -> ${out} (photo.wasm ${(wasm.byteLength / 1024).toFixed(1)} KiB, rev ${rev})`)

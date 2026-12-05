import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { makeSampleLog, SAMPLE_PATH, SAMPLE_ROUTINE } from "../src/log/sample";

const bytes = makeSampleLog({ source: SAMPLE_ROUTINE, sourcePath: SAMPLE_PATH, routine: "run" });
const out = fileURLToPath(new URL("../../examples/sample.wpilog", import.meta.url));
writeFileSync(out, bytes);
console.log(`Wrote ${out} (${Math.round(bytes.length / 1024)} KB)`);

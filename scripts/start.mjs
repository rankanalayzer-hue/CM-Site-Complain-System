// npm start: port 3100 locally, or the PORT a hosting provider assigns.
import { createRequire } from "node:module";

const next = createRequire(import.meta.url).resolve("next/dist/bin/next");
process.argv = [process.argv[0], next, "start", "-p", process.env.PORT || "3100", ...process.argv.slice(2)];
createRequire(import.meta.url)(next);

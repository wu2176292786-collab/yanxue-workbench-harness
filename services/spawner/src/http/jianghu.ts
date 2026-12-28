import { readFileSync } from "node:fs";

// Only fixed, public paths. No request input is used to construct a file path.
export const inkRoot = "/assets/jianghu-38/";
function asset(name: string) {
  return readFileSync(new URL("./jianghu/" + name, import.meta.url));
}
export const inkFiles = [
  ["pass.webp", "image/webp"],
  ["clean.webp", "image/webp"],
  ["mountains.webp", "image/webp"],
  ["Pen.woff2", "font/woff2"],
  ["Brush.woff2", "font/woff2"],
  ["fonts.txt", "text/plain; charset=utf-8"],
].map(([name, type]) => ({ path: inkRoot + name, type: type!, data: asset(name!) }));
export const inkStyle = asset("account.css").toString("utf8");
export const inkMotion = asset("flight.js").toString("utf8");

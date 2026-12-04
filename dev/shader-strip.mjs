// Node tests: a lit program with a surface texture (filter.mjs detail true / "tile" / "map" / "self") with every inserted piece
// taken out, which must be the plain lit program byte for byte (off = the program as before; dev/surface-detail.md).
const cut = (lines, from, to) => {
  const a = lines.findIndex(from);
  if (a < 0) return lines;
  const b = lines.findIndex((l, i) => i >= a && to(l));
  return [...lines.slice(0, a), ...lines.slice(b + 1)];
};
export function plainLight(src) {
  let L = src.split("\n");
  L = cut(L, (l) => l.includes("uniform vec3 uSelf"), (l) => l === "}");   // the uniform and selfLum()
  L = cut(L, (l) => l.startsWith("// the surface texture's slope at flat position P"), (l) => l.startsWith("float relief("));
  L = L.filter((l) => !/uniform sampler2D uDetail|uniform float uDetailK|uniform vec4 uDetailM|uniform float uSteady|^\s*att \*= relief\(sd\);|^\s*if \(uSteady <= 0\.0\) sd = detailSlope|^\s*vec2 sd = (uSteady > 0\.0 \? )?detailSlope|^\s*float amb = /.test(l));
  return L.join("\n").replace(" (* the texture's relief, slope sd)", "").replace(", vec2 sd){", "){").replace("(vScreen + d, h, sd)", "(vScreen + d, h)")
    .replaceAll("(amb + ", "(uAmb + ").replace("\n\n\n// direct light", "\n\n// direct light");
}

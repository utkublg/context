// The memory card look: 10x10 pixel icons, and one colour per AI app. Colours for each tone are
// in public/site.css (.tone-...).
import type { Category } from "./memories";

const PIXELS = {
  leaf: ".......### .....##### ...####### ..####.### ..###.#### ..##.####. ..#.#####. ..#####... .#........ #.........",
  shoe: ".......... .###...... .####..... .####.#... .######... .########. .######### .......... ########## .########.",
  house: "....##.... ...####... ..######.. .########. ########## .########. .###..###. .###..###. .###..###. ..........",
  heart: ".......... .##....##. ####..#### ########## ########## .########. ..######.. ...####... ....##.... ..........",
  talk: ".########. ########## ##.#.#.### ########## ##..#...## ########## .########. ..###..... ..##...... ..#.......",
  person: "...####... ..######.. ..######.. ..######.. ...####... .......... ..######.. .########. ########## ##########",
  people: ".......... .###..###. .###..###. .###..###. .......... ####..#### ####..#### ####..#### .......... ..........",
  clock: "..######.. .##....##. ##..#...## #...#....# #...#....# #...###..# #........# ##......## .##....##. ..######..",
  pan: ".......... .......... #######... #######... ########## ########## #######... .#####.... .......... ..........",
  star: "....##.... ....##.... ...####... ########## .########. ..######.. ..######.. .###..###. .##....##. ..........",
  bolt: ".....###.. ....###... ...###.... ..#######. .#######.. ....###... ...###.... ..###..... ..##...... .#........",
  plane: "....##.... ....##.... ...####... .########. ########## ##..##..## ....##.... ...####... ..##..##.. ..........",
  flag: ".##....... .#######.. .########. .########. .#######.. .##....... .##....... .##....... .##....... .##.......",
  check: ".......... ........## .......### ##....###. ###..###.. .######... ..####.... ...##..... .......... ..........",
  folder: ".......... .####..... ######.... ########## ########## ########## ########## ########## ########## .........."
};

export type PixelIcon = keyof typeof PIXELS;

/** A pixel icon as inline SVG, drawn in the current text colour. Always decorative. */
export function pixel(name: PixelIcon): string {
  const d = PIXELS[name]
    .split(" ")
    .flatMap((row, y) => [...row.matchAll(/#+/g)].map((m) => `M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`))
    .join("");
  return `<svg class="px" viewBox="0 0 10 10" shape-rendering="crispEdges" aria-hidden="true"><path fill="currentColor" d="${d}"/></svg>`;
}

/** One icon per kind of memory, so blocks with the same picture hold the same kind of thing. */
export const CATEGORY_ICON: Record<Category, PixelIcon> = {
  instructions: "talk",
  about_me: "person",
  preferences: "heart",
  projects: "folder",
  people: "people",
  goals: "flag",
  decisions: "check",
  current: "clock"
};

/** The colour class for the app that saved something. Anything we don't know by name gets one shared colour. */
export function tone(source: string): string {
  const s = source.toLowerCase();
  const known = ["chatgpt", "claude", "gemini", "grok"].find((app) => s.includes(app));
  return `tone-${known ?? "other"}`;
}

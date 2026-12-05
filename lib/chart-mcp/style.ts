import { INSTRUMENTS } from "../technical-analysis";
import type { ChartDrawing, LevelRole, TradeDirection, TradePart } from "./model";

type Plan = Extract<ChartDrawing, { type: "trade_plan" }>;
type Annotation = Exclude<ChartDrawing, Plan>;
type LevelOrPoint = Extract<Annotation, { type: "level" | "point" }>;

const neutral = "#d6acff";
const roleColors = { long: "#65d7b3", short: "#f28491", B: "#e2bd75", C: "#a7b2c2" };
const zoneColors = { SNR: "#e2bd75", FVG: "#71cbbb", RB: "#86b8f1", custom: neutral };
const roleText = { A: "вход", B: "цель", C: "стоп" };
const partRole = { entry: "A", target: "B", stop: "C" } as const;
const basicColors = new Set("black silver gray grey white maroon red purple fuchsia green lime olive yellow navy blue teal aqua cyan orange pink violet gold magenta".split(" "));

export function normalizedColor(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 8 || value !== value.trim()) return undefined;
  const color = value.toLowerCase();
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(color) || basicColors.has(color) ? color : undefined;
}

export function formatDrawingPrice(symbol: ChartDrawing["symbol"], price: number): string {
  const [whole, fraction] = price.toFixed(INSTRUMENTS[symbol].precision).split(".");
  const decimals = symbol === "EURUSD" ? fraction : fraction.replace(/0+$/, "");
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, " ") + (decimals ? "." + decimals : "");
}

function withoutPrice(label: string, price: string) {
  const end = /(?:^|\s)(\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)$/.exec(label);
  if (!end || Number(end[1].replace(/\s/g, "").replace(",", ".")) !== Number(price.replace(/ /g, ""))) return label;
  return label.slice(0, end.index).trimEnd();
}

const rolePrefix = /^([ABC])(?:\s*[-—–:·]\s*|\s+(?=(?:вход|entry|short|long|цель|target|стоп|stop)(?:\s|$))|$)/i;
const roleWord = { A: /^(?:вход|entry)(?=\s|$)/i, B: /^(?:цель|target)(?=\s|$)/i, C: /^(?:стоп|stop)(?=\s|$)/i };

// Recognize older labels with an explicit role prefix. Free-form commentary never determines direction.
function levelRole(d: LevelOrPoint) {
  const label = d.label.trim();
  const prefix = /^[ABC]/.test(label) ? rolePrefix.exec(label) : null;
  const legacyRole = prefix?.[1] as LevelRole | undefined;
  const role = d.type === "point"
    ? (d.kind === "A" || d.kind === "B" || d.kind === "C" ? d.kind : undefined)
    : d.role ?? legacyRole;
  let detail = prefix && role === prefix[1] ? label.slice(prefix[0].length) : label;
  if (role) detail = detail.replace(roleWord[role], "").trimStart();
  const directionWords = new Set(detail.toLowerCase().match(/\b(?:long|short)\b/g));
  const namedDirection = role === "A" && directionWords.size === 1 ? /^(long|short)(?=$|\s|[-—–:·])/i.exec(detail) : null;
  const legacyDirection = namedDirection?.[1].toLowerCase() as TradeDirection | undefined;
  const direction = d.direction ?? legacyDirection;
  if (namedDirection) detail = detail.slice(namedDirection[0].length).trimStart();
  return { role, direction, detail: role ? detail.replace(/^[-—–:·]\s*/, "") : detail };
}

function roleColor(role: LevelRole | undefined, direction?: TradeDirection) {
  if (role === "A" && direction) return roleColors[direction];
  return role === "B" || role === "C" ? roleColors[role] : neutral;
}

function roleTitle(role: LevelRole, price: string, direction?: TradeDirection) {
  const side = role === "A" && direction ? " " + direction.toUpperCase() : "";
  return `${role} — ${roleText[role]}${side} ${price}`;
}

export function drawingColor(d: Annotation): string {
  const custom = normalizedColor(d.color);
  if (custom) return custom;
  if (d.type === "zone") return zoneColors[d.kind];
  if (d.type === "dr") return "#96a5ff";
  if (d.type === "note") return neutral;
  const { role, direction } = levelRole(d);
  return roleColor(role, direction);
}

export function drawingTitle(d: Annotation): string {
  const fmt = (n: number) => formatDrawingPrice(d.symbol, n);
  if (d.type === "note") return d.text;
  if (d.type === "zone" || d.type === "dr") {
    const kind = d.type === "dr" ? "DR" : d.kind;
    const [low, high] = d.type === "dr" ? [d.low, d.high] : [d.bottom, d.top];
    const label = d.label.trim();
    const prices = (label.match(/\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?/g) ?? [])
      .map(value => Number(value.replace(/\s/g, "").replace(",", ".")));
    const containsPrices = [low, high].every(n => prices.includes(Number(fmt(n).replace(/ /g, ""))));
    return [new RegExp("\\b" + kind + "\\b", "i").test(label) ? "" : kind, label,
      containsPrices ? "" : fmt(low) + "–" + fmt(high)].filter(Boolean).join(" · ");
  }
  const { role, direction, detail } = levelRole(d);
  const price = fmt(d.price);
  const label = withoutPrice(detail, price);
  if (role) return roleTitle(role, price, direction) + (label ? " · " + label : "");
  const prefix = d.type === "point" ? d.kind + " · " : "";
  return prefix + (label ? label + " " : "") + price;
}

export function tradePartStyle(d: Plan, part: TradePart) {
  const role = partRole[part];
  return {
    color: normalizedColor(d.colors?.[part]) ?? roleColor(role, d.direction),
    title: roleTitle(role, formatDrawingPrice(d.symbol, d[part]), d.direction),
  };
}

export function wrapNoteLines(text: string, maxWidth: number, measure = (line: string) => Array.from(line).length): string[] {
  const lines: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, "\n").split("\n")) {
    let line = "";
    for (const word of paragraph.trim().split(/\s+/)) {
      const joined = line ? line + " " + word : word;
      if (measure(joined) <= maxWidth) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const character of word) {
        if (line && measure(line + character) > maxWidth) {
          lines.push(line);
          line = "";
        }
        line += character;
      }
    }
    lines.push(line);
  }
  return lines;
}

export const chartTheme = {
  background: "#16171B", up: "#26A69A", down: "#F23645", axis: "#9598A1",
  crosshair: "#6A6D78", target: "#E0A030", text: "#D1D4DC", grid: "#303136",
} as const;

const namedColors: Record<string,string> = {
  black:"000000", silver:"c0c0c0", gray:"808080", grey:"808080", white:"ffffff", maroon:"800000",
  red:"ff0000", purple:"800080", fuchsia:"ff00ff", green:"008000", lime:"00ff00", olive:"808000",
  yellow:"ffff00", navy:"000080", blue:"0000ff", teal:"008080", aqua:"00ffff", cyan:"00ffff",
  orange:"ffa500", pink:"ffc0cb", violet:"ee82ee", gold:"ffd700", magenta:"ff00ff",
};

export function isNamedChartColor(value:string) { return Object.hasOwn(namedColors,value); }

function luminance(color:string) {
  const raw = color.startsWith("#") ? color.slice(1) : namedColors[color.toLowerCase()];
  if (!raw) throw new Error("Unsupported chart color");
  const hex = raw.length === 3 ? [...raw].map(x => x+x).join("") : raw;
  const [r,g,b] = [0,2,4].map(i => {
    const v = parseInt(hex.slice(i,i+2),16)/255;
    return v <= 0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4;
  });
  return 0.2126*r + 0.7152*g + 0.0722*b;
}

export function contrastRatio(a:string,b:string) {
  const x=luminance(a), y=luminance(b);
  return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);
}

/** Preserve the chosen ink on the chart background whenever contrast permits. */
export function labelBacking(ink:string) {
  if (contrastRatio(ink,chartTheme.background) >= 4.5) return chartTheme.background;
  return contrastRatio(ink,"#FFFFFF") >= 4.5 ? "#FFFFFF" : "#000000";
}

export function contrastLabel(fill:string) {
  return labelBacking(fill);
}

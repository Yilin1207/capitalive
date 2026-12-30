export const LEGACY_RESEARCH_SYMBOLS = ['EURUSD', 'NAS100', 'EU50', 'JP225', 'UK100', 'GER40'] as const;
export const ACTIVE_RESEARCH_SYMBOLS = [...LEGACY_RESEARCH_SYMBOLS, 'USOIL'] as const;

export function canonicalSymbol(input:string) {
  const value=input.trim().toUpperCase();
  return value==='WTI'||value==='XTIUSD'?'USOIL':value;
}
export function canonicalFrame(value:string){
  const frame=value.toUpperCase();
  return frame==='MN'?'MN1':frame;
}

// Reading aid only. Never rewrite the transcript or create scientific fields.
export function unitNote(text){
 const flags=[...new Set(String(text).match(/(?:射[射氏式]|摄式|攝式|射射测|射射測)度|[万萬千百][%％]|[℃°]C[℃°]|[kK][pP][aA][%％]/gu)||[])]
 return flags.length?'请回听核对单位读音「'+flags.slice(0,5).join('」「')+'」。原始转写已保留。':''
}

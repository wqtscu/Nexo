// Coordinates are PDF.js viewport units at scale 1, with a top-left origin.
// Both the reader and the export service run this code. A rectangle can
// replace only complete, uniquely identified lines of translatable prose.
export const fontSizes=Object.freeze([80,90,100,115,130])
export const fontScaleKey='literatureTranslationFontPercent'
const printable=new Set(['title','heading','abstract','body','caption'])
const normalized=s=>s.normalize('NFKC').replace(/[\s\u00ad\u200b]/gu,'')
const valid=n=>Number.isFinite(n)&&Math.abs(n)<=10000
const bounds=r=>[r.x,r.y,r.w,r.h].every(valid)&&r.w>0&&r.h>0
const role=r=>r.role||'body'
const overlaps=(a,b)=>Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x)>.5&&
 Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y)>.5

export async function pageGeometry(page){
 const viewport=page.getViewport({scale:1})
 const result={width:viewport.width,height:viewport.height,rotation:viewport.rotation,items:[]}
 if(viewport.rotation!==0||viewport.width>3000||viewport.height>3000)return result
 const {items}=await page.getTextContent()
 const [a,,,d,e,f]=viewport.transform
 for(const item of items){
  if(!item.str?.trim())continue
  const [xx,xy,yx,yy,x,y]=item.transform
  if(Math.abs(xy)>.02||Math.abs(yx)>.02||xx<=0||yy<=0||item.dir!=='ltr')continue
  const h=Math.abs(d*yy)
  const box={x:a*x+e,y:d*y+f-.82*h,w:Math.abs(a*item.width),h,text:item.str}
  if(bounds(box))result.items.push(box)
 }
 return result
}

function printedLines({items,width,height}){
 if(!Array.isArray(items)||items.length>12000)throw Error('本页文字过于复杂，无法定位译文。')
 const lines=[]
 let count=0
 for(const item of items){
  if(!item||!bounds(item)||typeof item.text!=='string'||(count+=item.text.length)>200000)throw Error('原页文字位置无效。')
  const {x,y,w,h}=item,key=normalized(item.text)
  if(!key)continue
  const prev=lines.at(-1)
  const base=y+.82*h
  // Join words and inline indices but never span a column gap.
  if(prev&&Math.abs(prev.base-base)<.44*Math.max(h,prev.h)&&
     x>=prev.x+prev.w-.32*prev.h&&x<=prev.x+prev.w+.95*prev.h){
   prev.key+=key;prev.w=Math.max(prev.w,x+w-prev.x)
   const bottom=Math.max(y+h,prev.y+prev.h)
   prev.y=Math.min(y,prev.y);prev.h=bottom-prev.y
   prev.protected||=item.protected===true
  }else lines.push({x,y,w,h,base,key,protected:item.protected===true})
 }
 let offset=0
 for(const [i,line] of lines.entries()){
  const next=lines[i+1]
  if(next&&/[a-z]-$/i.test(line.key)&&/^[a-z]/.test(next.key)&&next.y>line.y)line.key=line.key.slice(0,-1)
  line.start=offset
  line.end=offset+=line.key.length
  line.safe=line.x>=0&&line.y>=0&&line.x+line.w<=width+.1&&line.y+line.h<=height+.1&&line.h>=4&&line.h<=144&&!line.protected
 }
 // Guard against coincident text, inset labels and vertically overlapping lines.
 const ordered=lines.slice().sort((a,b)=>a.y-b.y)
 for(const [i,a] of ordered.entries()){
  for(let j=i+1;j<ordered.length&&ordered[j].y<a.y+a.h;j++){
   if(overlaps(a,ordered[j]))a.safe=ordered[j].safe=false
  }
 }
 return lines
}

// Keep the actual characters in the selectable layer. Only displace indices
// when the surrounding token is a formula, an exponent or a citation.
const elements=new Set('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'.split(' '))
export function typography(text){
 const marks=[]
 const chemical=/(?<![A-Za-z0-9])(?:[A-Z][a-z]?|[()]|[\d₀-₉δxyzₓᵧ])+[+−⁺⁻]?(?![A-Za-z0-9]|[.,]\d)/gu
 for(const m of text.matchAll(chemical)){
  const value=m[0]
  if(value.length>128||!/[A-Z]/.test(value))continue
  const ion=/^([A-Z][a-z]?)(\d{0,3}[+−⁺⁻])$/.exec(value)
  if(ion&&elements.has(ion[1])){
   marks.push([m.index+ion[1].length,m.index+value.length,'sup']);continue
  }
  const atoms=[...value.matchAll(/([A-Z][a-z]?|\))([\d₀-₉δxyzₓᵧ]*)/gu)]
  if(atoms.length<2||atoms.some(a=>a[1]!==')'&&!elements.has(a[1])))continue
  for(const a of atoms)if(a[2])marks.push([m.index+a.index+a[1].length,m.index+a.index+a[0].length,'sub'])
 }
 for(const m of text.matchAll(/([⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+|₍?[₀₁₂₃₄₅₆₇₈₉₊₋]+₎?|\[\d{1,4}(?:[,，–-]\s*\d{1,4})*\])/gu)){
  marks.push([m.index,m.index+m[0].length,/^[₀-₎]/u.test(m[0])?'sub':'sup'])
 }
 let end=0
 const output=[]
 for(const [a,b,script] of marks.sort((l,r)=>l[0]-r[0]||r[1]-l[1])){
  if(a<end)continue
  if(a>end)output.push({text:text.slice(end,a)})
  output.push({text:text.slice(a,b),script})
  end=b
 }
 if(end<text.length)output.push({text:text.slice(end)})
 return output
}
const advance=s=>Array.from(s).reduce((width,c)=>width+(/[^\x00-\x7f]/u.test(c)?1:/[il\.,' ]/.test(c)?.32:/[MW]/.test(c)?.91:.62),0)
function tokensFor(text){
 const units=[]
 for(const m of text.matchAll(/\[[\d, –-]+\]|[a-zA-Z0-9₀-₉⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:[./_+-][a-zA-Z0-9]+)*[+−⁺⁻]?|[^\s]| +/gu)){
  const value=m[0]
  if(units.length&&/^[，。、；：！？）】％%.,;:!?)]$/.test(value))units.at(-1).text+=value
  else units.push({text:value})
 }
 return units.map(t=>({...t,em:advance(t.text)}))
}
function fit(rects,value,strong,percent){
 const units=tokensFor(value.replace(/\s/gu,' '))
 if(!units.length)return
 const height=Math.min(...rects.map(r=>r.h))
 const desired=height*.84*percent/100
 const minimum=Math.max(4.5,height*.54)
 for(let size=Math.min(height,desired);size>=minimum-.01;size-=.25){
  let pointer=0
  const lines=[]
  for(const r of rects){
   let width=0,label=''
   while(pointer<units.length){
    const u=units[pointer]
    if(width+u.em*size>r.w)break
    label+=u.text;width+=u.em*size;pointer++
   }
   if(label)lines.push({x:r.x,y:r.y,w:Math.min(r.w,width),h:r.h,size,strong,text:label})
   if(pointer===units.length)return lines
   if(!label)break
  }
 }
}

export function planTranslation(geometry,rows,percent=100){
 const {width,height,rotation}=geometry
 if(![width,height].every(n=>valid(n)&&n>0)||!Array.isArray(rows)||!fontSizes.includes(percent))throw Error('请核对原页和译文字号。')
 const candidates=rows.filter(r=>r&&printable.has(role(r))&&typeof r.original==='string'&&
  typeof r.translation==='string'&&r.translation.trim()&&r.translation!==r.original)
 const blocks=[],placed=new Set()
 const finish=()=>({width,height,blocks,unplaced:candidates.filter(r=>!placed.has(r))})
 if(rotation!==0||width>3000||height>3000||candidates.length>4000)return finish()
 const lines=printedLines(geometry)
 const page=lines.map(l=>l.key).join('')
 const matches=[]
 for(const row of candidates){
  const key=normalized(row.original)
  if(key.length<2)continue
  const start=page.indexOf(key)
  if(start<0||page.indexOf(key,start+1)!==-1)continue
  matches.push({row,start,end:start+key.length})
 }
 matches.sort((a,b)=>a.start-b.start)
 const byStart=new Map()
 for(const match of matches)byStart.set(match.start,byStart.has(match.start)?null:match)
 // Adjacent sentences often share a physical line. Require exact coverage
 // before erasing any part, and leave ambiguous, split or clipped lines alone.
 for(let i=0;i<lines.length;i++){
  const group=[],rects=[]
  let cursor=lines[i].start,j=i
  while(j<lines.length){
   const match=byStart.get(cursor)
   if(!match||group.length>=100)break
   cursor=match.end;group.push(match.row)
   while(j<lines.length&&lines[j].end<=cursor)rects.push(lines[j++])
   if(rects.at(-1)?.end===cursor)break
  }
  if(!rects.length||rects.at(-1).end!==cursor||rects.some(r=>!r.safe))continue
  if(rects.some((r,k)=>k&&(Math.abs(r.x-rects[0].x)>Math.max(3*r.h,rects[0].w*.5)||
    r.y-rects[k-1].y<.65*r.h||r.y-rects[k-1].y>2.5*r.h)))continue
  const value=group.map(r=>r.translation.trim()).join('')
  const strong=group.every(r=>role(r)==='title'||role(r)==='heading')
  const laid=fit(rects,value,strong,percent)
  if(!laid)continue
  blocks.push({rows:group,rects:rects.map(({x,y,w,h})=>({x,y,w,h})),lines:laid})
  for(const row of group)placed.add(row)
  i=j-1
 }
 return finish()
}

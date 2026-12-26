'use strict'
// Run with the packaged Node runtime. No document, account, network, or external package needed.
const fs=require('node:fs')
const path=require('node:path')
const assert=require('node:assert/strict')
const {createHash}=require('node:crypto')
const assets=path.resolve(__dirname,'..','ui','katex')
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const escapeText=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
function integrity(){
  const manifest=path.join(assets,'distribution.json')
  assert.equal(hash(manifest),'811c783fb553c2ecc9b265615809c000a0a08493a6d31117589cb869f9d55bc6')
  const {files,version}=JSON.parse(fs.readFileSync(manifest,'utf8'))
  assert.equal(version,'0.19.1')
  for(const [name,digest] of Object.entries(files)){
    const file=path.join(assets,name)
    assert(fs.lstatSync(file).isFile())
    assert.equal(hash(file),digest,name)
  }
  const css=fs.readFileSync(path.join(assets,'katex.min.css'),'utf8')
  const fonts=Array.from(css.matchAll(/url\(([^)]+)\)/g),m=>m[1])
  assert.equal(fonts.length,60)
  assert(fonts.every(font=>font.startsWith('fonts/')&&Object.hasOwn(files,font)))
  assert(fs.readFileSync(path.resolve(assets,'..','index.html'),'utf8').includes('href="katex/katex.min.css"'))
  console.log('PASS local KaTeX',version,'verified',Object.keys(files).length,'files including',fonts.length,'font assets')
}
async function run(){
  integrity()
  await require('./scientific-evidence.cjs')()
  const {replyHTML,tsvCell}=await import('../ui/reply.js')
  const {texAt,texBlock}=await import('../ui/math.js')
  const {renderFormula}=await import('../ui/math-render.js')
  const markdown=s=>replyHTML(s,escapeText)
  const ticks=String.fromCharCode(96).repeat(3)
  for(const input of ['x^2','\\ce{2H2 + O2 -> 2H2O}','\\pu{298 K}','\\sqrt{\\frac{1}{n}\\sum_i e_i^2}',
     '\\begin{aligned}\\sigma^2&=\\mathrm{Var}(X)\\\\&=E[X^2]-E[X]^2\\end{aligned}','\\text{平均数}','\\left|x\\right|']){
    const markup=renderFormula(input,true)
    assert.match(markup,/<math\b/)
    assert.match(markup,/class="katex-html"/)
    assert.match(markup,/application\/x-tex/)
    assert(!/<(script|iframe|img|a|style)\b/i.test(markup))
  }
  for(const expression of ['\\badcommand{x}','\\frac{1}{','\\href{https://invalid.example}{go}',
    '\\includegraphics{x}','\\htmlClass{link}{data}','\\def\\x{\\x}\\x','x'.repeat(4097)]){
    assert.equal(renderFormula(expression,true),false)
    assert(markdown('$$'+expression+'$$').includes(escapeText(expression)))
  }
  const bad='<img src=x onerror=bad>'
  assert(!markdown('$'+bad+'$').includes('<img'))
  assert(!/<img/i.test(renderFormula('\\text{'+bad+'}',false)))
  assert.equal(texAt('\\(a+b\\)',0).body,'a+b')
  assert.equal(texBlock(['\\[','x^2','\\]'],0).body,'\nx^2\n')
  assert.equal(texBlock(['$$','a+b',ticks,'$$'],0),null)
  for(const text of ['1 unit costs $20 or $30','\\$1 and \\$2','$x','unmatched \\[','$$','price $2.99, tax $1.00']){
    assert(!markdown(text).includes('rp-formula'),text)
  }
  const code='print("$x^2$")\n'+'a'.repeat(32000)
  const result=markdown([
    '## 统计量 $R^2$','**参数 \\(\\beta\\)**','',
    '| 指标 | 符号 | 值 |','| :--- | :---: | ---: |','| 概率 | $P(A|B)$ | -2.4e-2 |',
    '| a\\|b | '+ticks[0]+'A|B'+ticks[0]+' | =1+1 |','',
    '$$','\\frac{a}{b}','$$',ticks+'math','\\ce{H2O}',ticks,
    ticks+'python',code,ticks
  ].join('\n'))
  assert.equal((result.match(/class="rp-formula rp-inline"/g)||[]).length,3)
  assert.equal((result.match(/class="rp-formula rp-display"/g)||[]).length,2)
  assert.equal((result.match(/<tr>/g)||[]).length,3)
  assert(result.includes('<code>'+code+'</code>'))
  assert(result.includes('<code>A|B</code>')&&result.includes('a|b'))
  assert(result.includes('class="rp-right"')&&result.includes('class="rp-center"'))
  assert.equal(tsvCell('-2.4e-2'),'-2.4e-2')
  assert.equal(tsvCell('=1+1'),"'=1+1")
  assert.equal(tsvCell('$P(A|B)$'),'$P(A|B)$')
  console.log('PASS formula parsing, rendered MathML and HTML, chemistry, safe fallback, tables, numeric TSV and long fenced code')
}
run().catch(error=>{console.error(error);process.exitCode=1})

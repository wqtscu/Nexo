"""Reproducible synthetic PDFs using the production pypdf dependency only."""
import sys
from pathlib import Path
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject, NameObject, ArrayObject, NumberObject, TextStringObject, DecodedStreamObject

def make_pdf(file, texts, title='Synthetic literature fixture', *, page_markers=True):
    writer = PdfWriter()
    system = DictionaryObject({NameObject('/Registry'):TextStringObject('Adobe'),NameObject('/Ordering'):TextStringObject('GB1'),NameObject('/Supplement'):NumberObject(4)})
    descendant = DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/CIDFontType0'),NameObject('/BaseFont'):NameObject('/STSong-Light'),NameObject('/CIDSystemInfo'):system})
    font = DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type0'),NameObject('/BaseFont'):NameObject('/STSong-Light'),NameObject('/Encoding'):NameObject('/UniGB-UCS2-H'),NameObject('/DescendantFonts'):ArrayObject([writer._add_object(descendant)])})
    font_ref = writer._add_object(font)
    for number, text in enumerate(texts,1):
        page = writer.add_blank_page(width=595,height=842)
        page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):font_ref})})
        lines = ['SYNTHETIC TEST - NOT RESEARCH EVIDENCE', *text.split('\n'), f'Physical page {number}'] if page_markers else text.split('\n')
        commands = ['BT /F1 12 Tf 48 790 Td 22 TL']
        for i, line in enumerate(lines):
            if i: commands.append('T*')
            commands.append('<'+line.encode('utf-16-be').hex()+'> Tj')
        commands.append('ET')
        stream = DecodedStreamObject();stream.set_data('\n'.join(commands).encode('ascii'))
        page[NameObject('/Contents')] = writer._add_object(stream)
    writer.add_metadata({'/Title':title,'/Author':'Synthetic fixture generator'})
    with Path(file).open('wb') as f: writer.write(f)

if __name__ == '__main__':
    folder = Path(sys.argv[1]);folder.mkdir(parents=True,exist_ok=True)
    if sys.argv[2:] == ['--citation-pair']:
        first, second = 'Synthetic Impedance Protocol', 'Synthetic Impedance Validation'
        make_pdf(folder/'protocol.pdf', [
            first + '\nDOI: 10.5072/nexo.qa.protocol\nAbstract\nSynthetic impedance calibration at 20 degrees Celsius.',
            'References\n[1] Synthetic common method. https://doi.org/10.5072/nexo.qa.common',
        ], first)
        make_pdf(folder/'validation.pdf', [
            second + '\nDOI: 10.5072/nexo.qa.validation\nAbstract\nSynthetic impedance calibration at 35 degrees Celsius.\n'
            'The reference methods were checked [1-2, 7].',
            'References\n[1] ' + first + '. https://doi.org/10.5072/nexo.qa.protocol\n'
            '[2] Synthetic common method. https://doi.org/10.5072/nexo.qa.common',
        ], second)
        (folder/'citation-pair.ris').write_text(
            ''.join(f'TY  - JOUR\nTI  - {title}\nDO  - 10.5072/nexo.qa.{name}\nL1  - {name}.pdf\nER  -\n\n'
                    for name, title in [('protocol', first), ('validation', second)]),
            encoding='utf-8',
        )
        raise SystemExit(0)
    make_pdf(folder/'battery.pdf',['Lithium battery electrolyte transport.\n电池电解液传输和循环寿命。','Capacity retention 96 percent is synthetic.\n电池循环性能，纯合成数据。'],'Synthetic 电池研究')
    make_pdf(folder/'mechanics.pdf',['Mechanical tensile strain synthetic alloy strength.'])
    make_pdf(folder/'revision.pdf',['Old revision OLDREVISION.'])
    make_pdf(folder/'revision-new.pdf',['New revision NEWREVISION.'])
    make_pdf(folder/'isolated.pdf',['SECRETOTHERPROJECT isolated synthetic.'])
    make_pdf(folder/'long.pdf',[f'Cancelable page {i} battery synthetic.' for i in range(300)])
    writer=PdfWriter();page=writer.add_blank_page(width=595,height=842)
    visual=DecodedStreamObject();visual.set_data(b'0.5 g 40 40 200 200 re f')
    page[NameObject('/Contents')]=writer._add_object(visual)
    with (folder/'scan.pdf').open('wb') as f:writer.write(f)
    (folder/'corrupt.pdf').write_bytes(b'%PDF-1.7\nsynthetic malformed fixture\n')

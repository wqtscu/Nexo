"""Check the PDF front matter against a selected bibliographic record."""

import html
import re
import unicodedata

DOI = re.compile(r'10\.\d{4,9}/[-._;()/:a-z0-9]+', re.I)
PMC_PUBLICATION = re.compile(
    r'^[^\r\n]{0,170}\bAuthor manuscript; available in PMC\b[^\r\n]{0,100}\r?\n'
    r'[ \t]*Published in final edited form as:[ \t]*\r?\n'
    r'[^\r\n]{0,240}?\bdoi:[ \t]*(' + DOI.pattern + r')',
    re.I | re.M,
)


def doi_key(value):
    text = re.sub(r'^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)', '', str(value or '').strip(), flags=re.I)
    return text.lower() if DOI.fullmatch(text) else ''


def bibliographic_text(value):
    text = str(value or '')
    for _ in range(2):
        text = html.unescape(text)
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]*>', '', text)).strip()


def text_key(value):
    text = bibliographic_text(value).casefold()
    return ''.join(char for char in unicodedata.normalize('NFKD', text) if char.isalnum())


def verify_attachment(citation, pdf, page, *, supplementary=False):
    front = str(page or '')[:7500]
    if not front.strip():
        raise ValueError('PDF 首页没有可核对的文字，请提供含文字层的同一篇 PDF')
    title = text_key(citation.get('title'))
    pdf_title = pdf.get('title', '')
    is_si = bool(re.search(r'\b(?:supplementary (?:material|information)|supporting information)\b', pdf_title+'\n'+front[:2500], re.I))
    if supplementary and not is_si:
        raise ValueError('下载内容没有补充材料标识，未作为 SI 入库')
    if not supplementary and (re.search(r'^(?:supplementary (?:material|information)|supporting information)\b', pdf_title.strip(), re.I) or \
            re.search(r'^\s*(?:supplementary (?:material|information)|supporting information)\b', front, re.I)):
        raise ValueError('文件看起来是补充材料，请选择论文全文 PDF')

    expected = doi_key(citation.get('doi'))
    explicit_doi = doi_key(pdf.get('doi'))
    if expected and explicit_doi and explicit_doi != expected:
        raise ValueError('PDF 内的 DOI 与题录不一致，未补挂')
    front_key = text_key(front)
    exact_title = len(title) >= 8 and (title in front_key or title == text_key(pdf_title))
    names = citation.get('authors') or []
    first = str(names[0]) if isinstance(names, list) and names else ''
    name_parts = re.findall(r'[^\W\d_]+', first, re.UNICODE)
    surname = next((part for part in reversed(name_parts) if part.lower() not in ('jr', 'sr', 'iii', 'ii')), '')
    author_text = ' '.join([str(pdf.get('author') or ''), front[:3500]])
    author_parts = {text_key(part) for part in re.findall(r'[^\W\d_]+', author_text, re.UNICODE)}
    author_matches = len(surname) >= 2 and text_key(surname) in author_parts

    front_header = re.split(r'\babstract\b|摘要', front[:2500], maxsplit=1, flags=re.I)[0]
    front_dois = {item.rstrip('.,;)').lower() for item in DOI.findall(front_header)}
    # PMC manuscripts also print their own published citation below the front matter.
    manuscript_dois = {item.rstrip('.,;)').lower() for item in PMC_PUBLICATION.findall(front)}
    if expected and manuscript_dois and manuscript_dois != {expected}:
        raise ValueError('PMC 稿件首页的正式发表 DOI 与题录不一致，未补挂')
    doi_matches = bool(expected and (expected == explicit_doi or expected in front_dois or expected in manuscript_dois))
    # A DOI can appear in a reference to another paper on page one. The title
    # must agree as well, even if the two papers share an author.
    if doi_matches and exact_title:
        matched = ['doi', 'title']
    elif exact_title and author_matches and not (expected and front_dois and expected not in front_dois):
        matched = ['title', 'author']
    else:
        raise ValueError('无法确认 PDF 与题录是同一篇文献，请核对 DOI、题名和作者')
    year = str(citation.get('year') or '')
    if re.fullmatch(r'\d{4}', year) and re.search(r'(?<!\d)' + year + r'(?!\d)', front):
        matched.append('year')
    if supplementary:
        matched.append('supplementary')
    return matched

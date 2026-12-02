"""Converts Document Writer HTML & citations into an Overleaf-ready LaTeX .zip with ref.bib."""
from __future__ import annotations

import io
import re
import zipfile
from html.parser import HTMLParser
from typing import Any, Dict, List

from backend.rag.latex_compiler import sanitize_latex_text


def _clean_bib_value(val: Any) -> str:
    text = str(val or "").strip()
    text = re.sub(r"\s+", " ", text)
    return text.replace("{", "\\{").replace("}", "\\}")


def _make_bib_key(citation: Dict[str, Any], index: int) -> str:
    authors = str(citation.get("authors") or "").strip()
    year = str(citation.get("year") or "").strip()
    tokens = authors.split(",")[0].split(";")[0].split() if authors else []
    first_word = re.sub(r"[^a-zA-Z0-9]", "", tokens[-1]) if tokens else ""
    year_num = re.sub(r"[^0-9]", "", year)[:4]
    if first_word:
        return f"{first_word.lower()}{year_num or index}_{index}"
    return f"ref{index}"


def build_ref_bib(citations: List[Dict[str, Any]] | None) -> tuple[str, Dict[int, str]]:
    """Generates ref.bib content and returns a mapping of 1-based doc_index -> bib key."""
    if not citations:
        return "% No references cited in this document.\n", {}

    seen_keys: set[str] = set()
    index_to_key: Dict[int, str] = {}
    entries: List[str] = []

    for pos, cit in enumerate(citations, start=1):
        if not isinstance(cit, dict):
            continue
        doc_idx = int(cit.get("doc_index") or pos)
        raw_key = _make_bib_key(cit, doc_idx)
        key = raw_key
        suffix = 2
        while key in seen_keys:
            key = f"{raw_key}_{suffix}"
            suffix += 1
        seen_keys.add(key)
        index_to_key[doc_idx] = key

        title = _clean_bib_value(cit.get("paper_title") or cit.get("title") or cit.get("doc_name") or f"Reference {doc_idx}")
        authors = _clean_bib_value(cit.get("authors") or "Unknown Author")
        year = _clean_bib_value(cit.get("year") or "n.d.")
        venue = _clean_bib_value(cit.get("venue") or "")
        doi = _clean_bib_value(cit.get("doi") or "")
        url = _clean_bib_value(cit.get("url") or "")

        lines = [
            f"@article{{{key},",
            f"  author = {{{authors}}},",
            f"  title = {{{{{title}}}}},",
            f"  year = {{{year}}},",
        ]
        if venue:
            lines.append(f"  journal = {{{venue}}},")
        if doi:
            lines.append(f"  doi = {{{doi}}},")
        if url:
            lines.append(f"  url = {{{url}}},")
        lines.append("}")
        entries.append("\n".join(lines))

    return ("\n\n".join(entries) + "\n") if entries else "% No references cited.\n", index_to_key


class _WriterHTMLToLatexParser(HTMLParser):
    """Translates rich HTML emitted by DocumentWriter's contentEditable canvas into LaTeX."""

    def __init__(self, index_to_key: Dict[int, str]) -> None:
        super().__init__(convert_charrefs=True)
        self.index_to_key = index_to_key
        self.parts: List[str] = []
        self.in_pre = False
        self.in_table = False
        self.table_rows: List[List[str]] = []
        self.current_row: List[str] = []
        self.current_cell: List[str] = []
        self.in_cell = False
        self.skip_cite_text = False

    def _emit(self, text: str) -> None:
        if self.in_cell:
            self.current_cell.append(text)
        else:
            self.parts.append(text)

    def handle_starttag(self, tag: str, attrs: List[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = dict(attrs)
        if t in ("h1",):
            self._emit("\n\\section{")
        elif t in ("h2",):
            self._emit("\n\\subsection{")
        elif t in ("h3", "h4"):
            self._emit("\n\\subsubsection{")
        elif t in ("strong", "b"):
            self._emit("\\textbf{")
        elif t in ("em", "i"):
            self._emit("\\textit{")
        elif t == "u":
            self._emit("\\underline{")
        elif t == "ul":
            self._emit("\n\\begin{itemize}\n")
        elif t == "ol":
            self._emit("\n\\begin{enumerate}\n")
        elif t == "li":
            self._emit("  \\item ")
        elif t == "blockquote":
            self._emit("\n\\begin{quote}\n")
        elif t == "pre":
            self.in_pre = True
            self._emit("\n\\begin{verbatim}\n")
        elif t == "code" and not self.in_pre:
            self._emit("\\texttt{")
        elif t == "br":
            self._emit("\\\\\n")
        elif t == "hr":
            self._emit("\n\\noindent\\rule{\\textwidth}{0.4pt}\n\n")
        elif t == "table":
            self.in_table = True
            self.table_rows = []
        elif t == "tr" and self.in_table:
            self.current_row = []
        elif t in ("th", "td") and self.in_table:
            self.in_cell = True
            self.current_cell = []
        elif t == "span" and attr_map.get("data-cite-index"):
            try:
                cidx = int(attr_map["data-cite-index"] or 0)
            except ValueError:
                cidx = 0
            bib_key = self.index_to_key.get(cidx)
            if bib_key:
                self._emit(f"\\cite{{{bib_key}}}")
                self.skip_cite_text = True

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("h1", "h2", "h3", "h4"):
            self._emit("}\n\n")
        elif t in ("p", "div"):
            self._emit("\n\n")
        elif t in ("strong", "b", "em", "i", "u"):
            self._emit("}")
        elif t == "ul":
            self._emit("\\end{itemize}\n\n")
        elif t == "ol":
            self._emit("\\end{enumerate}\n\n")
        elif t == "li":
            self._emit("\n")
        elif t == "blockquote":
            self._emit("\n\\end{quote}\n\n")
        elif t == "pre":
            self.in_pre = False
            self._emit("\n\\end{verbatim}\n\n")
        elif t == "code" and not self.in_pre:
            self._emit("}")
        elif t in ("th", "td") and self.in_table:
            self.in_cell = False
            # handle_data already sanitized text nodes; re-sanitizing would escape underscores inside \cite{key}
            cell_text = " ".join("".join(self.current_cell).split())
            self.current_row.append(cell_text)
        elif t == "tr" and self.in_table:
            if self.current_row:
                self.table_rows.append(self.current_row)
        elif t == "table" and self.in_table:
            self.in_table = False
            self._emit(self._render_latex_table(self.table_rows))
        elif t == "span" and self.skip_cite_text:
            self.skip_cite_text = False

    def handle_data(self, data: str) -> None:
        if self.skip_cite_text:
            return
        if self.in_pre:
            self._emit(data)
        else:
            self._emit(sanitize_latex_text(data))

    @staticmethod
    def _render_latex_table(rows: List[List[str]]) -> str:
        if not rows:
            return ""
        col_count = max(len(r) for r in rows)
        col_spec = "l" * col_count
        lines = [
            "\n\\begin{table}[htbp]",
            "\\centering",
            f"\\begin{{tabular}}{{{col_spec}}}",
            "\\toprule",
        ]
        for idx, row in enumerate(rows):
            padded = row + [""] * (col_count - len(row))
            lines.append(" & ".join(padded) + r" \\")
            if idx == 0:
                lines.append("\\midrule")
        lines.extend(["\\bottomrule", "\\end{tabular}", "\\end{table}\n\n"])
        return "\n".join(lines)


def _replace_inline_bracket_cites(latex_body: str, index_to_key: Dict[int, str]) -> str:
    """Converts literal [N] bracket markers into \\cite{key} when matching ref.bib keys."""
    if not index_to_key:
        return latex_body

    def _repl(match: re.Match[str]) -> str:
        raw_nums = [int(n.strip()) for n in match.group(1).split(",") if n.strip().isdigit()]
        keys = [index_to_key[n] for n in raw_nums if n in index_to_key]
        if len(keys) == len(raw_nums) and keys:
            return f"\\cite{{{','.join(keys)}}}"
        return match.group(0)

    return re.sub(r"\[(\d+(?:\s*,\s*\d+)*)\]", _repl, latex_body)


def build_writer_latex_project(
    title: str,
    html: str,
    citations: List[Dict[str, Any]] | None = None,
    style: str = "ieee",
) -> tuple[str, str]:
    """Converts a Document Writer document and its citations into (main_tex, ref_bib)."""
    safe_title = sanitize_latex_text(title or "Untitled Document")
    ref_bib, index_to_key = build_ref_bib(citations)

    parser = _WriterHTMLToLatexParser(index_to_key)
    parser.feed(html or "")
    parser.close()

    body = "".join(parser.parts)
    body = _replace_inline_bracket_cites(body, index_to_key)
    body = re.sub(r"\n{3,}", "\n\n", body).strip()
    if not body:
        body = "% Empty document"

    bib_style_map = {
        "ieee": "ieeetr",
        "apa": "apalike",
        "harvard": "agsm",
        "chicago": "chicago",
    }
    bib_style = bib_style_map.get((style or "ieee").lower(), "plain")
    has_refs = bool(index_to_key)
    bib_block = (
        f"\n\n\\bibliographystyle{{{bib_style}}}\n\\bibliography{{ref}}\n"
        if has_refs
        else ""
    )

    main_tex = (
        "\\documentclass[11pt,a4paper]{article}\n"
        "\\usepackage[utf8]{inputenc}\n"
        "\\usepackage[T1]{fontenc}\n"
        "\\usepackage{amsmath,amssymb}\n"
        "\\usepackage{booktabs}\n"
        "\\usepackage{hyperref}\n"
        "\\usepackage[margin=1in]{geometry}\n\n"
        f"\\title{{{safe_title}}}\n"
        "\\date{}\n\n"
        "\\begin{document}\n"
        "\\maketitle\n\n"
        f"{body}"
        f"{bib_block}"
        "\n\\end{document}\n"
    )
    return main_tex, ref_bib


def create_writer_latex_zip_bytes(
    title: str,
    html: str,
    citations: List[Dict[str, Any]] | None = None,
    style: str = "ieee",
) -> bytes:
    """Packages main.tex, ref.bib, and README.md into an in-memory ZIP archive."""
    main_tex, ref_bib = build_writer_latex_project(title=title, html=html, citations=citations, style=style)

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("main.tex", main_tex)
        zf.writestr("ref.bib", ref_bib)
        zf.writestr(
            "README.md",
            f"# {title or 'Untitled Document'}\n\n"
            "Exported from ScholarsMate Document Writer.\n\n"
            "## Compile\n"
            "Upload this ZIP directly to Overleaf or compile locally with:\n"
            "```bash\npdflatex main.tex && bibtex main && pdflatex main.tex && pdflatex main.tex\n```\n",
        )
    buf.seek(0)
    return buf.getvalue()

# ScholarsMate

ScholarsMate is a research workspace for reading papers, asking questions about them, organizing references, and writing with citations. Add your PDFs to the Library, group relevant papers in a workspace, and open a cited page beside the conversation to check the evidence.

## Demo

[![Walkthrough of the ScholarsMate Library, PDF reader, research chat, Document Writer, Brain, and Literature Review Studio](docs/demo/scholarsmate-demo.gif)](docs/demo/scholarsmate-demo.mp4)

[Watch the full-resolution walkthrough (MP4)](docs/demo/scholarsmate-demo.mp4)

Try the same workflow with the fictional sample papers [cool roofs](docs/demo/samples/cool-roofs.pdf) and [street trees](docs/demo/samples/street-trees.pdf). The recording uses simulated model responses for chat and literature review.

## Features

| Feature | What you can do |
| --- | --- |
| Library | Import PDFs, BibTeX, and RIS. Look up references by DOI or arXiv ID, organize them in folders, review duplicates, and export citations. |
| Workspaces and chat | Group papers by research topic, start multiple conversations, and ask questions with the selected papers in scope. |
| PDF reader | Read papers in the browser and jump from page citations to the source. |
| Document Writer | Draft and format notes or manuscripts, insert citations from the Library, and export to Markdown, Word, PDF, or LaTeX. |
| Brain | Review remembered research context, manage saved memories, and control recording and recall. |
| Literature Review Studio | Compare selected papers in a synthesis matrix and assemble a structured review with PDF and LaTeX export. |

## Run locally

Use Python 3.12 and Node.js 22.12 or later. Run these commands from the repository root.

```sh
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
uvicorn backend.api.main:app --reload
```

In a second terminal, install and start the frontend.

```sh
npm --prefix frontend ci
npm --prefix frontend run dev
```

Open [ScholarsMate](http://localhost:5173) in your browser. The API runs on port 8000 and serves [interactive API docs](http://localhost:8000/docs).

You can start as a guest. For chat and other model-backed features, add a provider key under **Settings → API keys**, then select an available model in chat. The default Amazon Nova model requires access to Amazon Bedrock. The first PDF indexing run downloads the local embedding model. Install [Tectonic](https://tectonic-typesetting.github.io/) for server-side LaTeX PDF compilation.

## Project layout

- [`frontend/`](frontend/) contains the React and Vite app.
- [`backend/api/`](backend/api/) contains the FastAPI routes. The backend uses PyMuPDF for PDF parsing, ChromaDB for retrieval, SQLite for application records, and LiteLLM for model access.
- [`backend/tests/`](backend/tests/) contains the backend tests. Run them in a disposable checkout if you already have local app data.
- [`docs/development/features/`](docs/development/features/) contains the feature specifications.

Local runs store uploads and SQLite records in `data/` and the search index in `chroma_db/`. The `extras` branch preserves the Obsidian vault, agent skills, course materials, and historical project files.

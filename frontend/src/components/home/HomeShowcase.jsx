import { Folder, FileText } from 'lucide-react';

// Decorative CSS-only previews. aria-hidden: the card heading and text carry the meaning.
const Bars = ({ widths }) =>
  widths.map((w, i) => <div key={i} className="pv-bar" style={{ width: `${w}%` }} />);

function ChatPreview() {
  return (
    <div className="home-preview" aria-hidden="true">
      <div className="pv-col">
        <div className="pv-bubble">
          <Bars widths={[95, 70]} />
          <span className="pv-badge">[1] p. 4</span>
        </div>
        <div className="pv-bubble"><Bars widths={[80]} /></div>
      </div>
      <div className="pv-page"><Bars widths={[100, 90, 100, 60, 95, 85]} /></div>
    </div>
  );
}

function LibraryPreview() {
  return (
    <div className="home-preview" aria-hidden="true">
      <div className="pv-tree">
        <div><Folder size={13} /> Thesis</div>
        <div className="pv-in"><Folder size={13} /> Methods</div>
        <div className="pv-in2"><FileText size={12} /> Attention Is All You Need</div>
        <div className="pv-in2"><FileText size={12} /> BERT</div>
        <div className="pv-in"><Folder size={13} /> Related work</div>
        <div><Folder size={13} /> To read</div>
      </div>
    </div>
  );
}

function WriterPreview() {
  return (
    <div className="home-preview" aria-hidden="true">
      <div className="pv-doc">
        <div className="pv-title" />
        <Bars widths={[100, 92, 100, 70, 96, 88]} />
        <span className="pv-badge">94% Match</span>
      </div>
    </div>
  );
}

const PILLARS = [
  {
    id: 'chat',
    title: 'Chat with papers',
    text: 'Ask a question and get answers with page-exact citations next to the PDF.',
    Preview: ChatPreview,
  },
  {
    id: 'library',
    title: 'Library with folders',
    text: 'Keep your papers in folders. Add them by arXiv ID or DOI and export BibTeX.',
    Preview: LibraryPreview,
  },
  {
    id: 'writer',
    title: 'Document writer',
    text: 'Draft your paper, insert citations, and export to DOCX or PDF.',
    Preview: WriterPreview,
  },
];

export default function HomeShowcase() {
  return (
    <section aria-labelledby="home-pillars-h">
      <h2 id="home-pillars-h" className="home-h2">What you can do</h2>
      <div className="home-pillars">
        {PILLARS.map(({ id, title, text, Preview }) => (
          <article key={id} className="home-pillar">
            <Preview />
            <h3>{title}</h3>
            <p>{text}</p>
          </article>
        ))}
      </div>
    </section>
  );
}

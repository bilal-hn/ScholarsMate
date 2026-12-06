import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bold, BookMarked, BookOpen,
  Bookmark, BookmarkPlus, Brain, Check, CheckSquare, ChevronDown, ChevronRight,
  Copy, Download, FileCode, FilePlus, FileSpreadsheet, FileText, FileUp, Filter,
  Flame, Folder, FolderKanban, FolderOpen, FolderPlus, Inbox, Italic, LayoutGrid,
  Library, List, Maximize2, MessageSquare, Moon, Paperclip, PenLine, Plus, Quote,
  RefreshCw, Search, Sparkles, Sun, Table, Tag, ThumbsUp, Underline, X,
} from 'lucide-react';
import AppLogo, { BrandName } from '../common/AppLogo';
import { mountChessScene } from './chessScene';
import { initStages } from './stageAnimations';
import './home.css';

const HERO_PROMPTS = [
  'What are the key findings of sample2.pdf?',
  'What does sample2.pdf say about delta-tuning?',
  'Summarise the methodology of sample2.pdf',
];

const THEME_CYCLE = {
  clarity: { next: 'original', Icon: Sun, label: 'Light mode (switch to Dark)' },
  original: { next: 'amber', Icon: Moon, label: 'Dark mode (switch to Amber)' },
  amber: { next: 'clarity', Icon: Flame, label: 'Amber mode (switch to Light)' },
};

const SECTION_LABELS = ['Intro', 'Chat', 'Document writer', 'Library', 'More info'];
const FAQ_ITEMS = [
  {
    q: 'Why choose ScholarsMate?',
    a: 'ScholarsMate is more than a chat box. It is a full research workspace where you can organize papers in a library, ask questions from your files, and write documents with automatic citations and export.',
  },
  {
    q: 'How does ScholarsMate answer questions?',
    a: 'Every reply is based on the PDFs or library papers you attach, and shows the exact sources it used. Type @ in any message to tag a file.',
  },
  {
    q: 'How can I add papers to my library?',
    a: 'Upload PDFs directly, or paste a DOI or arXiv ID to import paper details and download open-access PDFs automatically.',
  },
  {
    q: 'Which citation and export formats are supported?',
    a: 'Copy or export references in APA 7th, IEEE, and BibTeX. In Document Writer, export drafts to Word (.docx), PDF, Markdown, or a LaTeX project (main.tex + ref.bib).',
  },
  {
    q: 'Can I choose which AI model answers?',
    a: 'Yes. Pick from the built-in models or add your own API keys in Settings, and group papers into workspaces with dedicated chats.',
  },
];
const INTRO_LETTERS = 'ScholarsMate'.split('');
const INTRO_MS = 4900;
const NAV_MS = 1900;

const ease = (u) => u * u * u * (u * (6 * u - 15) + 10);

export default function HomeView({
  onNavigate,
  currentUser,
  onOpenAuth,
  currentTheme = 'clarity',
  onThemeChange,
}) {
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const sceneRef = useRef(null);
  const stagesRef = useRef(null);
  const goToRef = useRef(() => {});
  const dismissIntroRef = useRef(() => {});
  const isAuthenticated = Boolean(currentUser && !currentUser.is_guest);
  const themeMeta = THEME_CYCLE[currentTheme] || THEME_CYCLE.clarity;
  const ThemeIcon = themeMeta.Icon;

  const [typedPrompt, setTypedPrompt] = useState(HERO_PROMPTS[0]);
  const [activeDot, setActiveDot] = useState(0);
  const [openFaq, setOpenFaq] = useState(0);
  const [introVisible, setIntroVisible] = useState(() =>
    typeof window !== 'undefined' ? !window.matchMedia('(prefers-reduced-motion: reduce)').matches : false,
  );
  const [introRunning, setIntroRunning] = useState(false);
  const [introDone, setIntroDone] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : true,
  );

  // Sync theme changes to the 3D scene
  useEffect(() => {
    sceneRef.current?.setTheme(currentTheme);
  }, [currentTheme]);

  // Hero prompt typing loop (client-side only)
  useEffect(() => {
    let alive = true;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      let idx = 0;
      while (alive) {
        const text = HERO_PROMPTS[idx % HERO_PROMPTS.length];
        for (let i = 1; i <= text.length && alive; i++) {
          setTypedPrompt(text.slice(0, i));
          await sleep(42);
        }
        await sleep(2400);
        for (let j = text.length; j >= 0 && alive; j -= 2) {
          setTypedPrompt(text.slice(0, Math.max(0, j)));
          await sleep(18);
        }
        idx++;
        await sleep(350);
      }
    })();
    return () => { alive = false; };
  }, []);

  // Main lifecycle: 3D scene, intro curtain, sliding deck / flow animations, and stage demos
  useEffect(() => {
    const root = containerRef.current;
    const canvas = canvasRef.current;
    if (!root || !canvas) return undefined;

    document.documentElement.classList.add('sm-home-active');

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const stages = initStages(root);
    stagesRef.current = stages;
    stages.runC();
    stages.runD();
    stages.runL();

    const screens = Array.from(root.querySelectorAll('.screen'));
    const edge = root.querySelector('#edge');
    const edgeL = root.querySelector('#edge-l');
    const edgeG = root.querySelector('#edge-g');

    let deck = false;
    let activeIdx = -1;
    let ticking = false;
    let navigating = false;
    let navAnim = 0;
    let navEnd = 0;
    let lastWheel = 0;
    let wheelHold = false;
    let idleT = null;
    let introTimer = null;
    let fallbackT = null;
    let hideTimer = null;
    let activeTimer = null;
    let safetyT = null;
    let scrollRaf = 0;
    let introStarted = reducedMotion;
    let introOnState = !reducedMotion;

    const lockScroll = (lock) => {
      document.documentElement.classList.toggle('sm-home-locked', lock);
    };

    const wantDeck = () => window.innerWidth >= 1024 && window.innerHeight >= 420;
    const fitOf = (s) => {
      const inn = s.querySelector('.screen-in');
      if (!inn) return 1;
      const h = inn.offsetHeight || 1;
      return Math.max(0.42, Math.min(1, (window.innerHeight - 112) / h));
    };
    const sceneP = () => {
      if (deck) return window.scrollY / window.innerHeight;
      const h = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      return (window.scrollY / h) * (screens.length - 1);
    };

    const onActive = (i) => {
      activeIdx = i;
      setActiveDot(i);
      screens.forEach((s, k) => s.classList.toggle('active', k === i));
      if (i === 1) stages.runC();
      else if (i === 2) stages.runD();
      else if (i === 3) stages.runL();
    };

    const layout = () => {
      ticking = false;
      sceneRef.current?.setProgress(sceneP());
      if (!edge) return;
      if (!deck) {
        edge.style.opacity = '0';
        return;
      }
      const vh = window.innerHeight;
      const p = window.scrollY / vh;
      let e = 0;
      let edgePts = null;

      screens.forEach((s, i) => {
        const t = p - i;
        const inn = s.querySelector('.screen-in');
        const vis = t > -1 && t < 1;
        s.style.visibility = vis ? 'visible' : 'hidden';
        if (!vis) return;
        s.style.zIndex = String(10 + i);
        if (t < 0) {
          const pr = 1 + t;
          const base = (1 - pr) * 112;
          const bulge = 9 * Math.sin(Math.PI * Math.max(0, Math.min(1, pr)));
          const pts = [];
          for (let k = 0; k <= 10; k++) {
            const xx = k * 10;
            pts.push([xx, base - bulge * Math.sin((Math.PI * xx) / 100)]);
          }
          s.style.clipPath = `polygon(${pts.map((pt) => `${pt[0]}% ${pt[1].toFixed(2)}%`).join(',')},100% 100%,0% 100%)`;
          s.style.transform = 'none';
          s.style.opacity = '1';
          if (inn) {
            inn.style.transform = `translateY(${(1 - pr) * 5}vh) scale(${fitOf(s)})`;
            inn.style.opacity = String(Math.max(0, Math.min(1, (pr - 0.3) / 0.6)));
          }
          e = pr > 0.02 && pr < 0.97 ? 1 : 0;
          edgePts = pts;
        } else {
          s.style.clipPath = 'none';
          s.style.opacity = String(Math.max(0, 1 - t * 2.1));
          s.style.transform = `scale(${1 - 0.03 * t}) translateY(${-t * 3}vh)`;
          if (inn) {
            inn.style.transform = `scale(${fitOf(s)})`;
            inn.style.opacity = '1';
          }
        }
      });

      if (edgePts && edgeL && edgeG) {
        const attr = edgePts.map((pt) => `${pt[0]},${pt[1].toFixed(2)}`).join(' ');
        edgeL.setAttribute('points', attr);
        edgeG.setAttribute('points', attr);
      }
      edge.style.display = 'block';
      edge.style.opacity = String(e);
      const idx = Math.max(0, Math.min(screens.length - 1, Math.round(p)));
      if (idx !== activeIdx && !introOnState) onActive(idx);
    };

    const animateTo = (idx, ms) => {
      idx = Math.max(0, Math.min(screens.length - 1, idx));
      const from = window.scrollY;
      const to = idx * window.innerHeight;
      const dist = Math.abs(to - from);
      if (dist < 2) {
        onActive(idx);
        return;
      }
      setActiveDot(idx);
      const dur = ms || Math.max(900, Math.min(NAV_MS * 1.35, (NAV_MS * dist) / window.innerHeight));
      const t0 = performance.now();
      const id = ++navAnim;
      navigating = true;
      const step = (now) => {
        if (id !== navAnim) return;
        const k = Math.min(1, (now - t0) / dur);
        window.scrollTo({ top: from + (to - from) * ease(k), behavior: 'instant' });
        if (k < 1) requestAnimationFrame(step);
        else {
          navigating = false;
          navEnd = performance.now();
        }
      };
      requestAnimationFrame(step);
    };

    const goTo = (id) => {
      const i = screens.findIndex((s) => s.id === id);
      if (i < 0) return;
      if (deck) animateTo(i);
      else screens[i].scrollIntoView({ behavior: 'smooth' });
    };
    goToRef.current = goTo;

    const curIdx = () => Math.round(window.scrollY / window.innerHeight);

    const dismissIntro = () => {
      if (!introOnState && introDone) return;
      clearTimeout(introTimer);
      clearTimeout(fallbackT);
      introTimer = null;
      introStarted = true;
      introOnState = false;
      setIntroDone(true);
      root.classList.remove('intro-on');
      sceneRef.current?.endIntro();
      screens.forEach((s) => s.classList.remove('active'));
      clearTimeout(activeTimer);
      activeTimer = setTimeout(() => {
        onActive(Math.max(0, Math.min(screens.length - 1, Math.round(sceneP()))));
      }, 450);
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        setIntroVisible(false);
        lockScroll(false);
        layout();
      }, 1100);
    };

    const startIntro = () => {
      if (introStarted) return;
      introStarted = true;
      clearTimeout(fallbackT);
      setIntroRunning(true);
      sceneRef.current?.playIntro();
      introTimer = setTimeout(dismissIntro, INTRO_MS);
    };

    dismissIntroRef.current = dismissIntro;

    const setMode = () => {
      deck = wantDeck();
      root.classList.toggle('deck', deck);
      root.classList.toggle('flow-anim', !deck);
      document.documentElement.classList.toggle('snap', deck);
      if (!deck) {
        screens.forEach((s) => {
          s.style.cssText = '';
          const inn = s.querySelector('.screen-in');
          if (inn) inn.style.cssText = '';
        });
      }
      layout();
    };

    const onWheel = (e) => {
      if (!deck || introOnState || e.ctrlKey) return;
      e.preventDefault();
      const now = performance.now();
      const gap = now - lastWheel;
      lastWheel = now;
      if (navigating) return;
      if (wheelHold) {
        if (gap > 150 || now - navEnd > 1200) wheelHold = false;
        else return;
      }
      if (Math.abs(e.deltaY) < 3) return;
      wheelHold = true;
      animateTo(curIdx() + (e.deltaY > 0 ? 1 : -1));
    };

    const onKeyDown = (e) => {
      if (!deck || introOnState || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target;
      const tag = t && t.tagName;
      if (/INPUT|TEXTAREA|SELECT/.test(tag || '') || (t && t.isContentEditable)) return;
      let d = 0;
      if (e.key === 'ArrowDown' || e.key === 'PageDown') d = 1;
      else if (e.key === 'ArrowUp' || e.key === 'PageUp') d = -1;
      else if (e.key === ' ' && !/BUTTON|A/.test(tag || '')) d = e.shiftKey ? -1 : 1;
      else if (e.key === 'Home') { e.preventDefault(); animateTo(0); return; }
      else if (e.key === 'End') { e.preventDefault(); animateTo(screens.length - 1); return; }
      if (!d) return;
      e.preventDefault();
      if (!navigating) animateTo(curIdx() + d);
    };

    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        scrollRaf = requestAnimationFrame(layout);
      }
      if (deck && !navigating) {
        clearTimeout(idleT);
        idleT = setTimeout(() => {
          if (navigating || introOnState) return;
          const i = curIdx();
          if (Math.abs(window.scrollY - i * window.innerHeight) > 2) animateTo(i, 800);
        }, 240);
      }
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', setMode);

    const onDblClick = () => {
      if (introOnState) dismissIntro();
    };
    window.addEventListener('dblclick', onDblClick);

    let io = null;
    if ('IntersectionObserver' in window) {
      io = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting || deck) return;
            entry.target.classList.add('in-view');
            const i = screens.indexOf(entry.target);
            if (i === 1) stages.runC();
            else if (i === 2) stages.runD();
            else if (i === 3) stages.runL();
          });
        },
        { threshold: 0.25 },
      );
      screens.forEach((s) => io.observe(s));
    } else {
      screens.forEach((s) => s.classList.add('in-view'));
    }

    if (reducedMotion) {
      root.classList.remove('intro-on');
    } else {
      root.classList.add('intro-on');
      lockScroll(true);
      fallbackT = setTimeout(startIntro, 5500);
      safetyT = setTimeout(dismissIntro, 12000);
    }

    sceneRef.current = mountChessScene(canvas, {
      initialTheme: currentTheme,
      introPending: !reducedMotion,
      onReady: () => { if (!reducedMotion) startIntro(); },
      onFail: () => { if (!reducedMotion) startIntro(); },
    });

    setMode();

    return () => {
      clearTimeout(introTimer);
      clearTimeout(fallbackT);
      clearTimeout(hideTimer);
      clearTimeout(activeTimer);
      clearTimeout(safetyT);
      clearTimeout(idleT);
      cancelAnimationFrame(scrollRaf);
      navAnim++;
      lockScroll(false);
      document.documentElement.classList.remove('sm-home-active', 'snap');
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', setMode);
      window.removeEventListener('dblclick', onDblClick);
      io?.disconnect();
      stages.destroy();
      sceneRef.current?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCycleTheme = useCallback(() => {
    onThemeChange?.(themeMeta.next);
  }, [onThemeChange, themeMeta.next]);

  return (
    <div
      ref={containerRef}
      data-home-theme={currentTheme}
      className="sm-home intro-on min-h-screen w-full antialiased"
    >
      {/* Startup intro overlay */}
      {introVisible && (
        <div
          id="startup-curtain"
          role="dialog"
          aria-modal="true"
          aria-label="ScholarsMate startup animation"
          className={`${introRunning ? 'run' : ''} ${introDone ? 'is-done' : ''}`}
        >
          <div className="intro-center">
            <div className="intro-title" aria-label="ScholarsMate">
              {INTRO_LETTERS.map((ch, idx) => (
                <span key={idx} className={idx >= 8 ? 'm' : ''} style={{ '--i': idx }}>
                  {ch}
                </span>
              ))}
            </div>
            <p className="intro-tagline">Your research, checkmated</p>
            <div className="intro-bar"><div className="intro-bar-fill" /></div>
          </div>
        </div>
      )}

      <canvas ref={canvasRef} id="bg-scene" aria-hidden="true" />
      <div id="bg-shaft" aria-hidden="true" />
      <div id="bg-veil" aria-hidden="true" />

      <svg id="edge" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polyline id="edge-g" points="0,112 100,112" stroke="var(--accent)" strokeWidth="7" fill="none" opacity=".22" vectorEffect="non-scaling-stroke" />
        <polyline id="edge-l" points="0,112 100,112" stroke="var(--accent)" strokeWidth="2" fill="none" vectorEffect="non-scaling-stroke" />
      </svg>

      <nav id="dots" aria-label="Sections">
        {['hero', 'chat', 'writer', 'library', 'more-info'].map((id, i) => (
          <button
            key={id}
            type="button"
            className={activeDot === i ? 'on' : ''}
            aria-label={SECTION_LABELS[i]}
            onClick={() => goToRef.current(id)}
          >
            <span>{SECTION_LABELS[i]}</span>
          </button>
        ))}
      </nav>

      <div id="snaps" aria-hidden="true">
        {SECTION_LABELS.map((lbl) => <div key={lbl} />)}
      </div>

      <div className="page-wrap min-h-screen flex flex-col">
        {/* Top Site Navigation */}
        <header className="sm-home-header sticky top-0 z-30 sm-surface border-b sm-border">
          <div className="max-w-7xl mx-auto px-6 md:px-8 h-16 flex items-center justify-between gap-6">
            <a
              href="#hero"
              onClick={(e) => { e.preventDefault(); goToRef.current('hero'); }}
              className="flex items-center gap-2.5 focus-visible:outline-none focus-visible:ring-2 rounded-md px-1"
            >
              <AppLogo
                className="h-5 w-5 sm-text"
                baseColor="var(--pwn-accent)"
              />
              <BrandName className="sm-font-display text-lg font-semibold sm-text" />
            </a>

            <nav aria-label="Primary" className="hidden md:flex items-center gap-8">
              {[
                ['chat', 'Chat'],
                ['writer', 'Document Writer'],
                ['library', 'Library'],
              ].map(([id, label]) => (
                <a
                  key={id}
                  href={`#${id}`}
                  onClick={(e) => { e.preventDefault(); goToRef.current(id); }}
                  className="text-sm font-medium sm-text-muted hover:opacity-80 transition-opacity"
                >
                  {label}
                </a>
              ))}
            </nav>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleCycleTheme}
                title={themeMeta.label}
                aria-label={themeMeta.label}
                className="inline-flex items-center justify-center w-9 h-9 rounded-full sm-surface-container border sm-border sm-text hover:opacity-85 transition-opacity cursor-pointer"
              >
                <ThemeIcon size={16} strokeWidth={1.5} aria-hidden="true" />
              </button>

              {!isAuthenticated && (
                <button
                  type="button"
                  onClick={() => onOpenAuth?.('login')}
                  className="inline-flex items-center justify-center rounded-full sm-surface-container border sm-border px-4 py-2 text-sm font-medium sm-text hover:opacity-85 transition-opacity cursor-pointer"
                >
                  Log in
                </button>
              )}

              <button
                type="button"
                onClick={() => onNavigate?.('chat')}
                className="inline-flex items-center justify-center rounded-full sm-bg-accent px-5 py-2 text-sm font-medium transition-opacity hover:opacity-90 active:scale-95 cursor-pointer"
              >
                Start researching
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 th" id="sm-home-root" data-home-theme={currentTheme}>
          {/* Hero */}
          <section id="hero" className="screen">
            <div className="screen-in max-w-7xl mx-auto px-6 md:px-8 w-full flex flex-col items-center text-center gap-7">
              <h1 className="sm-font-display text-4xl md:text-[56px] md:leading-[64px] tracking-[-0.025em] font-bold sm-text text-balance max-w-4xl">
                One workspace to read, chat, cite, and write
              </h1>

              <p className="text-lg sm-text-muted text-pretty max-w-2xl leading-7">
                Chat with your papers, write documents with built-in citations, and organize your library in one place.
              </p>

              {/* Animated Prompt Bar */}
              <div className="w-full max-w-2xl rounded-xl sm-surface-container border sm-border p-4 flex flex-col gap-4 text-left">
                <div className="flex items-center justify-between gap-2 border-b sm-border pb-3">
                  <span className="inline-flex items-center gap-1.5 rounded-md sm-surface-container-high px-2.5 py-1 text-xs font-medium sm-text">
                    <FileText size={14} strokeWidth={1.5} className="sm-text-primary" aria-hidden="true" />
                    <span>sample2.pdf</span>
                  </span>
                  <span className="text-xs font-medium sm-text-muted">Paper Assistant</span>
                </div>

                <div className="min-h-12 flex items-center">
                  <p className="text-base md:text-lg sm-text">
                    <span>{typedPrompt}</span>
                    <span className="hero-caret" aria-hidden="true" />
                  </p>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {[
                      ['chat', 'Chat'],
                      ['writer', 'Document Writer'],
                      ['library', 'Library'],
                    ].map(([id, label]) => (
                      <a
                        key={id}
                        href={`#${id}`}
                        onClick={(e) => { e.preventDefault(); goToRef.current(id); }}
                        className="rounded-full sm-surface-low border sm-border px-3 py-1 text-xs font-medium sm-text-muted hover:opacity-85 transition-opacity"
                      >
                        {label}
                      </a>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => goToRef.current('chat')}
                    aria-label="Jump to interactive chat preview"
                    className="inline-flex items-center justify-center w-9 h-9 rounded-full sm-bg-accent hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <ArrowDown size={16} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Section 1: Research Chat */}
          <section id="chat" className="screen">
            <div className="screen-in max-w-7xl mx-auto px-6 md:px-8 w-full grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
              <div className="lg:col-span-5 flex flex-col gap-4">
                <h2 className="sm-font-display text-3xl md:text-4xl tracking-tight font-semibold sm-text text-balance">
                  Ask your papers, get answers from your files
                </h2>
                <p className="text-base md:text-lg sm-text-muted text-pretty leading-7">
                  Attach PDFs, books, or library papers and get answers from your own files. Type{' '}
                  <span className="text-xs font-medium sm-text sm-surface-container px-1.5 py-0.5 rounded-sm">@</span>{' '}
                  to tag a file anywhere in your message.
                </p>

                <ul className="flex flex-col gap-3 pt-2">
                  <li className="flex items-start gap-3">
                    <FileUp size={18} strokeWidth={1.5} className="sm-text-primary mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="text-sm md:text-base sm-text-muted">Drag-and-drop uploads with suggested prompts per document</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <Table size={18} strokeWidth={1.5} className="sm-text-primary mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="text-sm md:text-base sm-text-muted">Structured overviews, key findings, and comparison tables with referenced sources</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <FolderKanban size={18} strokeWidth={1.5} className="sm-text-primary mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="text-sm md:text-base sm-text-muted">Dedicated workspaces for grouped papers and per-chat model selection</span>
                  </li>
                </ul>

                <div className="flex items-center gap-3 pt-4">
                  <button
                    type="button"
                    onClick={() => onNavigate?.('chat')}
                    className="inline-flex items-center justify-center gap-2 rounded-full sm-bg-inverted px-5 py-2.5 text-sm font-medium transition-opacity hover:opacity-90 cursor-pointer"
                  >
                    <span>Start chatting</span>
                    <ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="lg:col-span-7">
                <div className="rounded-lg sm-surface-low border sm-border p-2">
                  <div className="sc" id="cs">
                    <div className="ch0">
                      <div className="stage">
                        <div className="empty" id="c_emp">
                          <div className="wm">
                            <svg className="pw" width="22" height="30" viewBox="0 0 64 84">
                              <rect className="b" x="14" y="2" width="36" height="22" rx="11" />
                              <path className="b" d="M24 26h16l8 38H16z" />
                              <rect className="s" x="6" y="64" width="52" height="14" rx="7" />
                            </svg>
                            Scholars<span>Mate</span>
                          </div>
                          <div className="tg">Your research, checkmated</div>
                          <div className="nd" id="c_nd">
                            <b>No documents attached yet</b>
                            <br />
                            Upload documents or select from your library to start chatting.
                          </div>
                          <div className="sg" id="c_sg">
                            <div>Summarise the methodology of sample2</div>
                            <div>Which datasets and baselines does sample2 use?</div>
                            <div>What are the limitations of sample2?</div>
                          </div>
                        </div>
                        <div className="thread" id="c_th">
                          <div className="you">
                            <span className="chip">
                              <FileText size={13} strokeWidth={1.5} style={{ color: 'var(--a2)' }} />
                              sample2.pdf
                            </span>
                            <div className="yt">what is this document about</div>
                          </div>
                          <div className="ai">
                            <div className="blk" id="cb0">
                              <span className="mt">@ bedrock/us.amazon.nova-2-lite-v1:0</span>
                              <div className="src">
                                <Library size={13} strokeWidth={1.5} />
                                1 Referenced Source
                                <ChevronRight size={13} strokeWidth={1.5} style={{ marginLeft: 'auto' }} />
                              </div>
                            </div>
                            <div className="blk" id="cb1">
                              <h4>Overview</h4>
                              <div id="c_ov" />
                            </div>
                            <div className="blk" id="cb2">
                              <h4>Key findings</h4>
                              <ul style={{ margin: 0, paddingLeft: 16 }}>
                                <li><b>Parameter optimization</b>: tuning only a small portion of parameters.</li>
                                <li><b>Efficiency</b>: big cuts in memory and computation.</li>
                              </ul>
                            </div>
                            <div className="blk" id="cb3">
                              <h4>Performance summary</h4>
                              <table>
                                <tbody>
                                  <tr><th>Task</th><th>PT (Base)</th><th>PT (Large)</th><th>FT</th></tr>
                                  <tr><td>SCIQ</td><td>96.95</td><td>98.53</td><td>98.30</td></tr>
                                  <tr><td>WIQA</td><td>36.10</td><td>65.27</td><td>79.82</td></tr>
                                </tbody>
                              </table>
                            </div>
                            <div className="blk" id="cb4">
                              <div className="stats">
                                <span>575 tok</span><span>|</span><span>0.31s</span><span>|</span><span>1855 tok/s</span>
                                <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                                  <RefreshCw size={12} strokeWidth={1.5} />
                                  <ThumbsUp size={12} strokeWidth={1.5} />
                                  <Copy size={12} strokeWidth={1.5} />
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="comp">
                        <div className="crow" id="c_cr">
                          <span className="chip">
                            <FileText size={12} strokeWidth={1.5} />
                            sample2.pdf
                            <X size={12} strokeWidth={1.5} />
                          </span>
                        </div>
                        <div className="inp" id="c_inp">
                          <span className="ph">Message ScholarsMate or type @ to tag a file…</span>
                        </div>
                        <div className="tb">
                          <LayoutGrid size={14} strokeWidth={1.5} />
                          <Plus size={14} strokeWidth={1.5} />
                          <Brain size={14} strokeWidth={1.5} style={{ color: 'var(--a2)' }} />
                          <span style={{ marginLeft: 'auto' }} className="pill">
                            <FileText size={12} strokeWidth={1.5} style={{ color: '#378ADD' }} />
                            Paper Assistant
                          </span>
                          <span className="pill" style={{ fontFamily: 'var(--font-mono)' }}>@ bedrock/us.amazon…</span>
                          <div className="send" id="c_sd">
                            <ArrowUp size={13} strokeWidth={2} />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Section 2: Document Writer */}
          <section id="writer" className="screen">
            <div className="screen-in max-w-7xl mx-auto px-6 md:px-8 w-full grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
              <div className="lg:col-span-7 order-2 lg:order-1">
                <div className="rounded-lg sm-surface-low border sm-border p-2">
                  <div className="sc" id="ds">
                    <div className="menu" id="d_mn">
                      <div className="t">Document</div>
                      <div className="it" id="d_new">
                        <Plus size={15} strokeWidth={1.5} />
                        <span><b>New</b><small>Empty document in chat</small></span>
                      </div>
                      <div className="it">
                        <FolderOpen size={15} strokeWidth={1.5} />
                        <span><b>Open</b><small>All existing documents</small></span>
                      </div>
                      <div className="it">
                        <FileText size={15} strokeWidth={1.5} />
                        <span><b>Side Panel</b><small>Open current draft</small></span>
                      </div>
                      <div className="it">
                        <Maximize2 size={15} strokeWidth={1.5} />
                        <span><b>Fullscreen Editor</b><small>Open /documentwriter</small></span>
                      </div>
                    </div>

                    <div className="dp" id="d_dp">
                      <div className="dpi">
                        <div className="r1">
                          <span style={{ color: 'var(--mu)' }}>Editing</span>
                          <div className="sel1">
                            <span>Delta Tuning</span>
                            <ChevronDown size={13} strokeWidth={1.5} />
                          </div>
                        </div>
                        <div className="r2">
                          <FileText size={15} strokeWidth={1.5} />
                          <b style={{ fontWeight: 500 }}>Document</b>
                          <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center' }}>
                            <span className="bt"><Copy size={12} strokeWidth={1.5} /></span>
                            <span className="bt" id="d_ex"><Download size={12} strokeWidth={1.5} />Export</span>
                            <span className="bt" id="d_mx" style={{ background: 'transparent', borderColor: 'transparent' }}>
                              <svg id="d_mxi" className="st-ico" viewBox="0 0 24 24">
                                <polyline points="15 3 21 3 21 9" /><polyline points="9 21 3 21 3 15" />
                                <line x1="21" x2="14" y1="3" y2="10" /><line x1="3" x2="10" y1="21" y2="14" />
                              </svg>
                            </span>
                            <X size={14} strokeWidth={1.5} />
                          </span>
                        </div>

                        <div className="em" id="d_em">
                          <div>
                            <FileText size={16} strokeWidth={1.5} style={{ color: '#378ADD' }} />
                            <span>Microsoft Word (.docx)<small>Formatted Word document</small></span>
                          </div>
                          <div id="d_pdf">
                            <Download size={16} strokeWidth={1.5} style={{ color: '#e0665f' }} />
                            <span>PDF Document (.pdf)<small>Printable publication layout</small></span>
                          </div>
                          <div>
                            <FileSpreadsheet size={16} strokeWidth={1.5} />
                            <span>Markdown (.md)<small>Clean text synthesis</small></span>
                          </div>
                          <div>
                            <FileCode size={16} strokeWidth={1.5} style={{ color: '#1D9E75' }} />
                            <span>LaTeX Project (.zip)<small>main.tex + ref.bib</small></span>
                          </div>
                        </div>

                        <div className="tbar">
                          <ArrowLeft size={14} strokeWidth={1.5} />
                          <ArrowRight size={14} strokeWidth={1.5} />
                          <span>Normal text</span>
                          <span>Source Serif 4</span>
                          <span>12</span>
                          <Bold size={13} strokeWidth={1.75} />
                          <Italic size={13} strokeWidth={1.75} />
                          <Underline size={13} strokeWidth={1.75} />
                          <List size={13} strokeWidth={1.75} />
                          <Table size={13} strokeWidth={1.75} />
                          <span className="cite"><Bookmark size={12} strokeWidth={1.5} />Cite</span>
                        </div>

                        <div className="cv">
                          <div className="pg">
                            <h1 id="d_ti" />
                            <div className="bd2" id="d_bd" />
                            <div className="fl" id="d_fl">
                              <span className="fm" id="d_fm"><BookmarkPlus size={12} strokeWidth={1.5} />Find Match</span>
                              <span><Library size={12} strokeWidth={1.5} />Library</span>
                              <span><Brain size={12} strokeWidth={1.5} />Ask AI</span>
                              <span><Bold size={12} strokeWidth={1.75} /></span>
                              <span><Italic size={12} strokeWidth={1.75} /></span>
                            </div>
                            <div className="refs" id="d_rf">
                              <hr />
                              <h2>References</h2>
                              <div><b>[1]</b><span>N. Ding, “Parameter-efficient fine-tuning of large-scale pre-trained language models,” 2023.</span></div>
                            </div>
                          </div>
                        </div>

                        <div className="st">
                          <span id="d_cnt">0 words · 0 characters · 1 page · 0 citations</span>
                          <span style={{ marginLeft: 'auto' }} className="bdg">Letter</span>
                          <span>A4</span>
                          <span>Saved</span>
                        </div>

                        <div className="pn" id="d_pn">
                          <div className="ph1">
                            <Bookmark size={15} strokeWidth={1.5} />
                            Cite
                            <X size={14} strokeWidth={1.5} style={{ marginLeft: 'auto' }} />
                          </div>
                          <div className="tabs">
                            <div>From library</div>
                            <div className="a">AI match</div>
                          </div>
                          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--mu)', margin: '10px 10px 0' }}>
                            Claim selection
                          </div>
                          <div className="q">
                            “Delta-Tuning: Refers to optimizing a small subset of model parameters while keeping the rest fixed, thereby reducing computational and storage costs.”
                          </div>
                          <div className="mc" id="d_mc">
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 500 }}>
                              <FileText size={13} strokeWidth={1.5} />
                              Parameter-efficient fine-tuning…
                              <span className="bdg">74%</span>
                            </div>
                            <div style={{ color: 'var(--mu)', margin: '3px 0 0 19px' }}>Ning Ding (2023) · p.2</div>
                            <div className="sn">“This analysis attempts to comprehensively analyse recent advances in delta-tuning…”</div>
                            <div className="ib" id="d_ib"><Check size={13} strokeWidth={2} />Insert Citation</div>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="ov" id="d_ov">
                      <div className="dl">
                        <div style={{ fontWeight: 500, fontSize: 14 }}>Name your new document</div>
                        <div style={{ color: 'var(--mu)', marginTop: 3 }}>Enter a title for your new document.</div>
                        <div className="fi" id="d_dn2">e.g., Literature Review Draft</div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 14, justifyContent: 'flex-end' }}>
                          <span style={{ color: 'var(--mu)' }}>Cancel</span>
                          <div className="cr" id="d_cr">Create Document</div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-5 order-1 lg:order-2 flex flex-col gap-4">
                <h2 className="sm-font-display text-3xl md:text-4xl tracking-tight font-semibold sm-text text-balance">
                  Draft beside your chat, cite with AI Match
                </h2>
                <p className="text-base md:text-lg sm-text-muted text-pretty leading-7">
                  Open a draft in the chat side panel or fullscreen editor. Highlight any claim to locate the backing paper and page, then insert citations that update your reference list automatically.
                </p>

                <ul className="flex flex-col gap-3 pt-2">
                  <li className="flex items-start gap-3">
                    <BookmarkPlus size={18} strokeWidth={1.5} className="sm-text-primary mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="text-sm md:text-base sm-text-muted">Find Match locates the best source and page for any highlighted claim</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <Sparkles size={18} strokeWidth={1.5} className="sm-text-primary mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="text-sm md:text-base sm-text-muted">Ask AI critiques, tightens, or rewrites selected text inside the editor</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <Download size={18} strokeWidth={1.5} className="sm-text-primary mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="text-sm md:text-base sm-text-muted">Export to Word (.docx), PDF, Markdown, or LaTeX (main.tex + ref.bib)</span>
                  </li>
                </ul>

                <div className="flex items-center gap-3 pt-4">
                  <button
                    type="button"
                    onClick={() => onNavigate?.('documentwriter')}
                    className="inline-flex items-center justify-center gap-2 rounded-full sm-bg-inverted px-5 py-2.5 text-sm font-medium transition-opacity hover:opacity-90 cursor-pointer"
                  >
                    <span>New document</span>
                    <PenLine size={16} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Section 3: Paper Library */}
          <section id="library" className="screen">
            <div className="screen-in max-w-7xl mx-auto px-6 md:px-8 w-full grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
              <div className="lg:col-span-5 flex flex-col gap-4">
                <h2 className="sm-font-display text-3xl md:text-4xl tracking-tight font-semibold sm-text text-balance">
                  Every paper and reference, organized in one place
                </h2>
                <p className="text-base md:text-lg sm-text-muted text-pretty leading-7">
                  Organize papers with folders, workspaces, and tags. Read PDFs, edit metadata, open any paper in chat, or import by DOI and arXiv ID.
                </p>

                <ul className="flex flex-col gap-3 pt-2">
                  <li className="flex items-start gap-3">
                    <FolderKanban size={18} strokeWidth={1.5} className="sm-text-primary mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="text-sm md:text-base sm-text-muted">Folders, workspaces, tags, and smart collections (Unfiled, Has PDF, Duplicates)</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <BookOpen size={18} strokeWidth={1.5} className="sm-text-primary mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="text-sm md:text-base sm-text-muted">Built-in PDF reader, metadata enrichment, and one-click paper chat</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <Quote size={18} strokeWidth={1.5} className="sm-text-primary mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="text-sm md:text-base sm-text-muted">Copy or export citations in APA 7th, IEEE, and BibTeX (Overleaf)</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <FilePlus size={18} strokeWidth={1.5} className="sm-text-primary mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="text-sm md:text-base sm-text-muted">Upload PDFs or import via DOI and arXiv ID with open-access PDFs fetched automatically</span>
                  </li>
                </ul>

                <div className="flex items-center gap-3 pt-4">
                  <button
                    type="button"
                    onClick={() => onNavigate?.('library')}
                    className="inline-flex items-center justify-center gap-2 rounded-full sm-bg-inverted px-5 py-2.5 text-sm font-medium transition-opacity hover:opacity-90 cursor-pointer"
                  >
                    <span>Open your library</span>
                    <ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="lg:col-span-7">
                <div className="rounded-lg sm-surface-low border sm-border p-2">
                  <div className="sc" id="ls">
                    <div className="lv" id="l_lv">
                      <div className="lt">
                        <svg className="pw" width="11" height="15" viewBox="0 0 64 84">
                          <rect className="b" x="14" y="2" width="36" height="22" rx="11" />
                          <path className="b" d="M24 26h16l8 38H16z" />
                          <rect className="s" x="6" y="64" width="52" height="14" rx="7" />
                        </svg>
                        Scholars<span style={{ color: 'var(--wm)', marginLeft: -4 }}>Mate</span>
                      </div>
                      <div className="lb">
                        <div className="ll">
                          <div className="lh">
                            <FolderOpen size={15} strokeWidth={1.5} />
                            Library
                            <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                              <Search size={13} strokeWidth={1.5} />
                              <FilePlus size={13} strokeWidth={1.5} />
                            </span>
                          </div>
                          <div className="ml"><Folder size={13} strokeWidth={1.5} />My Library</div>
                          <div className="sl">Folders<FolderPlus size={12} strokeWidth={1.5} /></div>
                          <div className="em2">No folders yet. Use + to create one.</div>
                          <div className="sl">Workspaces<Plus size={12} strokeWidth={1.5} /></div>
                          <div className="em2">No workspaces yet.</div>
                          <div className="sl">Smart collections</div>
                          <div className="li"><Inbox size={13} strokeWidth={1.5} />Unfiled</div>
                          <div className="li"><Paperclip size={13} strokeWidth={1.5} />Has PDF</div>
                          <div className="li"><Copy size={13} strokeWidth={1.5} />Duplicates</div>
                          <div style={{ marginTop: 12, border: '1px solid var(--bd)', borderRadius: 6, padding: '4px 7px', color: 'var(--mu)', display: 'flex', gap: 6, alignItems: 'center' }}>
                            <Filter size={12} strokeWidth={1.5} />Filter tags…
                          </div>
                          <div className="em2" id="l_nt" style={{ marginTop: 4 }}>No tags available</div>
                          <div className="tg2" id="l_t1"><Tag size={12} strokeWidth={1.5} />#arXiv</div>
                          <div className="tg2" id="l_t2"><Tag size={12} strokeWidth={1.5} />#cs.LG</div>
                          <div className="gc"><MessageSquare size={12} strokeWidth={1.5} />Go to Chat</div>
                        </div>

                        <div className="lc">
                          <div className="tb2">
                            <span style={{ display: 'flex', alignItems: 'center' }}>
                              <FilePlus size={15} strokeWidth={1.5} />
                              <ChevronDown size={11} strokeWidth={1.5} />
                            </span>
                            <span className="pb" id="l_pls"><Plus size={15} strokeWidth={1.5} /></span>
                            <FileUp size={15} strokeWidth={1.5} />
                            <Download size={15} strokeWidth={1.5} />
                            <RefreshCw size={14} strokeWidth={1.5} />
                            <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                              <CheckSquare size={14} strokeWidth={1.5} />Select
                            </span>
                          </div>
                          <div className="th2">
                            <span style={{ flex: 1 }}>Title</span>
                            <span style={{ width: 44 }}>Year</span>
                          </div>
                          <div className="rw nw" id="l_n1">
                            <ChevronDown size={12} strokeWidth={1.5} />
                            <FileCode size={14} strokeWidth={1.5} />
                            <span className="ttl">Direct Preference Optimization: Your Language Model…</span>
                            <span className="bg2">arXiv</span>
                            <span style={{ width: 34, fontFamily: 'var(--font-mono)' }}>2023</span>
                          </div>
                          <div className="ex nw" id="l_n2">
                            <FileText size={13} strokeWidth={1.5} />
                            <span>Full Text PDF:</span>
                            <span className="fn">Rafailov_2023_Direct_Preference.pdf</span>
                            <span className="smb">Read PDF</span>
                            <span className="smb">Chat</span>
                          </div>
                          <div className="rw" id="l_r1">
                            <ChevronRight size={12} strokeWidth={1.5} />
                            <FileText size={14} strokeWidth={1.5} />
                            <span className="ttl">Parameter-efficient fine-tuning of large-scale…</span>
                            <span className="bg2">DOI</span>
                            <span style={{ width: 34, fontFamily: 'var(--font-mono)' }}>2023</span>
                          </div>
                        </div>

                        <div className="lr">
                          <div className="emp2" id="l_emp">
                            <div style={{ width: 42, height: 42, borderRadius: 10, background: 'var(--cd2)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <BookMarked size={18} strokeWidth={1.5} />
                            </div>
                            <b style={{ fontWeight: 500, color: 'var(--tx)', fontSize: 13 }}>No item selected</b>
                            Select an item to view its metadata, abstract, and notes.
                          </div>
                          <div className="dt" id="l_d1">
                            <div className="dh">Parameter-efficient fine-tuning of large-scale pre-trained language models</div>
                            <div className="ab"><span>Read PDF</span><span>Chat</span><span>Enrich</span></div>
                            <div className="tabs">
                              <div className="a" id="l_d1i">Info</div>
                              <div>Abstract</div>
                              <div id="l_d1c">Cite</div>
                              <div>Notes</div>
                            </div>
                            <div className="pp on" id="l_p1">
                              <div className="f"><label>Item Type</label><div>Journal Article</div></div>
                              <div className="f"><label>Title</label><div>Parameter-efficient fine-tuning of large-scale pre-trained language models</div></div>
                              <div className="f"><label>Author</label><div>Ning Ding; Yujia Qin; Guang Yang…</div></div>
                              <div className="f"><label>Publication</label><div>Nature Machine Intelligence</div></div>
                              <div className="f"><label>Date</label><div>2023</div></div>
                            </div>
                            <div className="pp" id="l_p2">
                              <div style={{ color: 'var(--mu)', fontSize: 11, marginBottom: 8 }}>One-click citation formats:</div>
                              <div className="cc">
                                <b>APA 7th<span><Copy size={11} strokeWidth={1.5} /> Copy</span></b>
                                <pre>Ning Ding et al. (2023). Parameter-efficient fine-tuning of large-scale pre-trained language models. Nature Machine Intelligence.</pre>
                              </div>
                              <div className="cc">
                                <b>IEEE<span><Copy size={11} strokeWidth={1.5} /> Copy</span></b>
                                <pre>Ning Ding et al., “Parameter-efficient fine-tuning…,” 2023.</pre>
                              </div>
                            </div>
                          </div>
                          <div className="dt" id="l_d2">
                            <div className="dh">Direct Preference Optimization: Your Language Model is Secretly a Reward Model</div>
                            <div className="ab"><span>Read PDF</span><span>Chat</span><span>Enrich</span></div>
                            <div className="tabs"><div className="a">Info</div><div>Abstract</div><div>Cite</div><div>Notes</div></div>
                            <div className="pp on">
                              <div className="f"><label>Item Type</label><div>Preprint (arXiv)</div></div>
                              <div className="f"><label>Title</label><div>Direct Preference Optimization: Your Language Model is Secretly a Reward Model</div></div>
                              <div className="f"><label>Author</label><div>Rafael Rafailov; Archit Sharma; Eric Mitchell…</div></div>
                              <div className="f"><label>arXiv ID</label><div style={{ fontFamily: 'var(--font-mono)' }}>2305.18290</div></div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="ov" id="l_ov">
                      <div className="dl" style={{ width: 310 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 500, fontSize: 14 }}>
                          <Plus size={16} strokeWidth={1.5} />Add by identifier
                          <X size={15} strokeWidth={1.5} style={{ marginLeft: 'auto', color: 'var(--mu)' }} />
                        </div>
                        <div style={{ borderTop: '1px solid var(--bd)', margin: '10px 0' }} />
                        <div style={{ color: 'var(--mu)', lineHeight: 1.55 }}>
                          Enter any DOI (e.g. 10.1145/3292500.3330964) or arXiv ID (e.g. 2305.18290) to import paper details into your library.
                        </div>
                        <div className="fi" id="l_idin" style={{ fontFamily: 'var(--font-mono)', borderRadius: 8, height: 34 }}>
                          Paste DOI (10.xxxx/…) or arXiv ID…
                        </div>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
                          <CheckSquare size={16} strokeWidth={1.5} style={{ color: 'var(--a2)' }} />
                          Auto-download Open-Access PDF if available
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 14, borderTop: '1px solid var(--bd)', paddingTop: 10 }}>
                          <span style={{ color: 'var(--mu)' }}>Cancel</span>
                          <span className="go" id="l_go">
                            <RefreshCw size={13} strokeWidth={1.5} />
                            <span id="l_gol">Lookup &amp; Add</span>
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* More info & FAQ */}
          <section id="more-info" className="screen">
            <div className="screen-in max-w-3xl mx-auto px-6 md:px-8 w-full flex flex-col gap-5">
              <div className="text-center flex flex-col gap-1.5">
                <h2 className="sm-font-display text-3xl md:text-4xl tracking-tight font-semibold sm-text text-balance">
                  More information
                </h2>
                <p className="text-sm md:text-base sm-text-muted">
                  Common questions and quick links to start working in ScholarsMate
                </p>
              </div>

              <div className="flex flex-col gap-2">
                {FAQ_ITEMS.map((item, idx) => {
                  const isOpen = openFaq === idx;
                  return (
                    <div
                      key={item.q}
                      className="rounded-xl sm-surface-container border sm-border overflow-hidden"
                    >
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setOpenFaq(isOpen ? -1 : idx)}
                        className="w-full px-5 py-3 flex items-center justify-between gap-4 text-left text-sm md:text-base font-medium sm-text hover:opacity-85 transition-opacity cursor-pointer"
                      >
                        <span>{item.q}</span>
                        <ChevronDown
                          size={16}
                          strokeWidth={1.5}
                          className={`shrink-0 sm-text-muted transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
                          aria-hidden="true"
                        />
                      </button>
                      {isOpen && (
                        <div className="px-5 pb-3.5 text-sm sm-text-muted leading-6 border-t sm-border pt-2.5">
                          {item.a}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => onNavigate?.('chat')}
                    className="inline-flex items-center gap-1.5 rounded-full sm-bg-accent px-4 py-2 text-xs md:text-sm font-medium hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <MessageSquare size={14} strokeWidth={1.5} aria-hidden="true" />
                    <span>Open Chat</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate?.('documentwriter')}
                    className="inline-flex items-center gap-1.5 rounded-full sm-surface-container border sm-border px-4 py-2 text-xs md:text-sm font-medium sm-text hover:opacity-85 transition-opacity cursor-pointer"
                  >
                    <PenLine size={14} strokeWidth={1.5} aria-hidden="true" />
                    <span>Document Writer</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate?.('library')}
                    className="inline-flex items-center gap-1.5 rounded-full sm-surface-container border sm-border px-4 py-2 text-xs md:text-sm font-medium sm-text hover:opacity-85 transition-opacity cursor-pointer"
                  >
                    <BookMarked size={14} strokeWidth={1.5} aria-hidden="true" />
                    <span>Library</span>
                  </button>
                </div>

                <a
                  href="https://github.com/bilal-hn/ScholarsMate"
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="ScholarsMate on GitHub"
                  className="inline-flex items-center gap-2 rounded-full sm-surface-container border sm-border px-4 py-2 text-xs md:text-sm font-medium sm-text hover:opacity-85 transition-opacity"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M12 1.27a11 11 0 0 0-3.48 21.46c.55.09.73-.24.73-.53v-1.85c-3.03.66-3.67-1.45-3.67-1.45-.5-1.26-1.21-1.6-1.21-1.6-.99-.68.07-.67.07-.67 1.09.08 1.67 1.12 1.67 1.12.97 1.66 2.54 1.18 3.16.9.1-.7.38-1.18.69-1.45-2.42-.27-4.96-1.21-4.96-5.38 0-1.19.42-2.16 1.12-2.92-.11-.28-.49-1.38.11-2.88 0 0 .92-.29 3 1.12a10.4 10.4 0 0 1 5.5 0c2.08-1.41 3-1.12 3-1.12.6 1.5.22 2.6.11 2.88.7.76 1.12 1.73 1.12 2.92 0 4.18-2.54 5.1-4.97 5.37.39.34.74 1 .74 2.02v3c0 .29.19.63.74.53A11 11 0 0 0 12 1.27Z" />
                  </svg>
                  <span>GitHub</span>
                </a>
              </div>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}

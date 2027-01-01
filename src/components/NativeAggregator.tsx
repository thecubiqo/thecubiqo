'use client';

import dynamic from 'next/dynamic';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import styles from '@/next/app/aggregator/aggregator.module.css';

const CubeScene = dynamic(() => import('@/next/components/CubeScene'), { ssr: false });

type ResponseState = 'ready' | 'running' | 'complete' | 'blocked';

type ModelCard = {
  id: string;
  name: string;
  mark: string;
  accent: string;
  detail: string;
  answer: string;
  state: ResponseState;
};

const seedModels: ModelCard[] = [
  { id: 'chatgpt', name: 'ChatGPT', mark: '✦', accent: '#5eead4', detail: 'OpenAI', answer: 'Ready to reason through the question.', state: 'ready' },
  { id: 'claude', name: 'Claude', mark: 'A', accent: '#fb923c', detail: 'Anthropic', answer: 'Ready to provide a careful second perspective.', state: 'ready' },
  { id: 'gemini', name: 'Gemini', mark: '✧', accent: '#60a5fa', detail: 'Google', answer: 'Ready to explore alternatives and evidence.', state: 'ready' },
  { id: 'grok', name: 'Grok', mark: '𝕏', accent: '#e5e7eb', detail: 'xAI', answer: 'Ready when the connected session is available.', state: 'ready' },
  { id: 'mini', name: 'GPT-4o mini', mark: 'M', accent: '#38bdf8', detail: 'OpenAI', answer: 'Ready to compare.', state: 'ready' }
];
const ids: Record<string,string> = { chatgpt:'gpt-4o', claude:'claude-sonnet', gemini:'gemini-flash', grok:'grok-3-mini', mini:'gpt-4o-mini' };

function statusLabel(state: ResponseState) {
  return state === 'running' ? 'Thinking' : state === 'complete' ? 'Complete' : state === 'blocked' ? 'Blocked' : 'Ready';
}

export default function NativeAggregator() {
  const [question, setQuestion] = useState('');
  const [models, setModels] = useState(seedModels);
  const [runCount, setRunCount] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [lastQuestion, setLastQuestion] = useState('');
  const [savedContexts, setSavedContexts] = useState<string[]>([]);
  const [contextMode, setContextMode] = useState<'new' | 'continued'>('new');
  const [contextNotice, setContextNotice] = useState('');

  const visibleModels = useMemo(() => showAll ? models : models.slice(0, 4), [models, showAll]);
  const completed = models.filter((model) => model.state === 'complete').length;
  const running = models.filter((model) => model.state === 'running').length;

  useEffect(() => {
    // CubiQo's app shell intentionally locks the document for its dashboard.
    // This standalone, long-form preview must restore normal page scrolling.
    const html = document.documentElement;
    const body = document.body;
    const previous = { htmlOverflow: html.style.overflow, bodyOverflow: body.style.overflow, htmlHeight: html.style.height, bodyHeight: body.style.height };
    html.style.overflow = 'auto';
    body.style.overflow = 'auto';
    html.style.height = 'auto';
    body.style.height = 'auto';
    return () => {
      html.style.overflow = previous.htmlOverflow;
      body.style.overflow = previous.bodyOverflow;
      html.style.height = previous.htmlHeight;
      body.style.height = previous.bodyHeight;
    };
  }, []);

  async function runQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submittedQuestion = question.trim();
    if (!submittedQuestion || running) return;
    const prompt = contextMode === 'continued' && lastQuestion ? lastQuestion + '\nFollow-up: ' + submittedQuestion : submittedQuestion;
    if (prompt.length > 4000) { setContextNotice('Shorten the question or start a new search.'); return; }
    setLastQuestion(submittedQuestion);
    setContextNotice('');
    setRunCount((count) => count + 1);
    setModels((current) => current.map((model) => ({ ...model, state: 'running', answer: 'Waiting for the response stream…' })));
    try {
      const response = await fetch('/api/compare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, models: Object.values(ids) }) });
      const payload = await response.json() as { results?: Array<{ modelId: string; output: string | null }>; error?: string };
      if (!response.ok || !payload.results) throw new Error('Comparison unavailable. Please retry.');
      setModels((current) => current.map((model) => {
        const result = payload.results?.find((item) => item.modelId === ids[model.id]);
        return { ...model, state: result?.output ? 'complete' : 'blocked', answer: result?.output || 'No answer available from this provider.' };
      }));
      setQuestion('');
      setContextMode('new');
    } catch (error) {
      const message = 'Comparison unavailable. Please retry.';
      setModels((current) => current.map((model) => ({ ...model, state: 'blocked', answer: message })));
    }
  }

  function saveContext() {
    if (!lastQuestion) return;
    setSavedContexts((current) => current.includes(lastQuestion) ? current : [...current, lastQuestion]);
    setContextNotice('Context saved to the left rail.');
  }

  function continueInContext() {
    if (!lastQuestion) return;
    setContextMode('continued');
    setContextNotice('The previous question will be included with your follow-up.');
  }

  function startNewSearch() {
    setQuestion('');
    setLastQuestion('');
    setModels(seedModels.map((model) => ({ ...model })));
    setRunCount(0);
    setShowAll(false);
    setContextMode('new');
    setContextNotice('New search started.');
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <a className={styles.brand} href="/">CUBI<span>Q</span>O</a>
        <nav aria-label="Primary navigation">
          <a href="#how-it-works">How it works</a>
          <a href="#responses">Compare</a>
          <a href="#use-cases">Use cases</a>
        </nav>
        <button className={styles.headerButton} type="button" onClick={() => document.getElementById('question')?.focus()}>Ask a question <span>↗</span></button>
      </header>

      <section className={styles.hero} id="how-it-works">
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>Native AI chat aggregator</p>
          <h1>Ask once.<br /><span>See every mind.</span></h1>
          <p className={styles.lede}>Submitting sends your question to configured OpenAI, Anthropic, Google and xAI models. Avoid private information.</p>
        </div>
        <div className={styles.cube} aria-label="Interactive CubiQo prism visual"><CubeScene /></div>
      </section>

      <div className={styles.searchRow}>
        <form className={styles.questionForm} onSubmit={runQuestion}>
          <label className={styles.srOnly} htmlFor="question">Your question</label>
          <input id="question" value={question} onChange={(event) => setQuestion(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} placeholder={contextMode === 'continued' ? 'Continue this context…' : 'Ask anything in natural language…'} />
          <button type="submit" aria-label="Run question" disabled={Boolean(running)}>{running ? '…' : '→'}</button>
        </form>
        {completed > 0 && <div className={styles.contextActions} aria-label="Context actions">
          <button type="button" className={styles.contextTag} onClick={saveContext}>Save context</button>
          <button type="button" className={`${styles.contextTag} ${contextMode === 'continued' ? styles.contextTagActive : ''}`} onClick={continueInContext}>Continue in context</button>
          <button type="button" className={styles.contextTag} onClick={startNewSearch}>New search</button>
        </div>}
      </div>
      {contextNotice && <p className={styles.contextNotice} role="status">{contextNotice}</p>}
      <div className={styles.privacyLine}><span>◈ Five models</span><i /> <span>⌁ Availability varies</span><i /> <span>⊙ Responses stay separate</span></div>

      {savedContexts.length > 0 && <aside className={styles.contextRail} aria-label="Saved contexts">
        <span className={styles.contextRailLabel}>Saved</span>
        {savedContexts.map((saved, index) => <button type="button" className={styles.contextBubble} key={`${saved}-${index}`} disabled={Boolean(running)} onClick={()=>{setQuestion(saved);setContextMode('new');}} title={saved} aria-label={`Saved context ${index + 1}: ${saved}`}><span>{String(index + 1).padStart(2, '0')}</span></button>)}
      </aside>}

      <section className={styles.steps} id="use-cases">
        {[
          ['01', 'Ask once', 'One prompt in natural language.'],
          ['02', 'Compare top AI chats', 'Every connected model answers side by side.'],
          ['03', 'Decide with context', 'Keep the raw responses before you synthesize.']
        ].map(([number, title, copy]) => <article key={number}><b>{number}</b><div><h2>{title}</h2><p>{copy}</p></div></article>)}
      </section>

      <section className={styles.responses} id="responses">
        <div className={styles.sectionHeading}><div><p className={styles.eyebrow}>Live response room</p><h2>{running ? 'Listening to the room…' : completed ? `${completed} answers captured` : 'Multiple leading AI chats. Side by side.'}</h2></div><span className={styles.roundBadge}>Round {runCount || '—'}</span></div>
        <div className={styles.responseGrid}>
          {visibleModels.map((model) => <article className={`${styles.card} ${model.state === 'running' ? styles.cardRunning : ''}`} key={model.id} style={{ '--accent': model.accent } as React.CSSProperties}>
            <div className={styles.cardTop}><div className={styles.modelIdentity}><span className={styles.modelMark}>{model.mark}</span><div><h3>{model.name}</h3><p>{model.detail}</p></div></div><span className={styles.cardStatus}>{statusLabel(model.state)}</span></div>
            <div className={styles.answer}>{model.state === 'running' ? <><span className={styles.skeleton} /><span className={styles.skeletonShort} /></> : model.answer}</div>
            <div className={styles.cardFooter}><span className={styles.stateDot} />{model.state === 'complete' ? 'Answer received' : 'Comparison'}</div>
          </article>)}
        </div>
        <button className={styles.showAll} type="button" onClick={() => setShowAll((value) => !value)}>{showAll ? 'Show fewer' : `Show all ${models.length} model windows`} <span>{showAll ? '↑' : '↓'}</span></button>
      </section>

      <footer className={styles.footer}><span>© CubiQo</span><span>Parallel thinking, one clear view.</span><span>CubiQo comparison studio</span></footer>
    </main>
  );
}

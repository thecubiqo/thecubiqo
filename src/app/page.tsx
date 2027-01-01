'use client';

import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Brand } from '../../frontend/src/components/CubiqoUniverse';
import prompts from '../../frontend/src/components/starters.json';
import styles from './launch.module.css';

export default function LandingPage() {
  const router = useRouter();
  return (
    <main className={styles.site} data-testid="landing-page" onClick={event => {
      if (event.target instanceof Element && !event.target.closest('a') && !window.getSelection()?.toString()) router.push('/app');
    }}>
      <header className={styles.header}>
        <Brand/>
        <Link href="/app">Launch App <span aria-hidden="true">↗</span></Link>
      </header>
      <section className={styles.hero}>
        <p className={styles.label}>VOICE + TEXT</p>
        <h1>Follow your<br/><em>curiosity.</em></h1>
        <p className={styles.detail}>Ask CubiQo a question. Explore it out loud, compare ideas, or turn a thought into your next step.</p>
        <Link href="/app" className="cq-action">Launch App <span aria-hidden="true">→</span></Link>
      </section>
      <section className={styles.questions} aria-label="Try a question">
        {prompts.map(({id,label,question})=><Link key={id} href={'/app?start='+id}>
          <div className={styles.label}>{label} <span aria-hidden="true">↗</span></div>{question}
        </Link>)}
      </section>
    </main>
  );
}

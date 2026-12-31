'use client';

import { useRouter } from 'next/navigation';
import Link from 'next/link';
import styles from './launch.module.css';

export default function LandingPage() {
  const router = useRouter();
  return (
    <main className={styles.site} data-testid="landing-page" onClick={(event) => {
      if (event.target instanceof Element && !event.target.closest("a") && !window.getSelection()?.toString()) {
        router.push("/app");
      }
    }}>
      <header className={styles.header}>
        <Link className={styles.brand} href="/app">CubiQo<span> / </span>INTELLIGENCE</Link>
        <Link className={styles.navLaunch} href="/app">Launch App <span aria-hidden="true">↗</span></Link>
      </header>
      <section className={styles.hero}>
        <div className={styles.copy}>
          <h1>Curiosity has<br/><em>no limits.</em></h1>
          <p>What would you like to understand? Follow a question from the first spark of curiosity to a plan you can use.</p>
          <Link href="/app" className={styles.launch}>Launch App <span aria-hidden="true">↗</span></Link>
        </div>
        <div className={styles.observatory} aria-hidden="true">
          <div className={styles.orbit}/><div className={styles.orbitTwo}/>
          <div className={styles.planet}/><div className={styles.scan}/>
        </div>
      </section>
      <section className={styles.questions} aria-label="Questions to explore">
        <div><h2>Understand</h2><p>How do trees share resources underground?</p></div>
        <div><h2>Imagine</h2><p>What would a city designed for silence sound like?</p></div>
        <div><h2>Act</h2><p>How could I test my idea in a weekend?</p></div>
      </section>
    </main>
  );
}

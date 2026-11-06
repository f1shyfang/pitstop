import Link from "next/link";
import { Logo } from "@/components/fastlane/ui";
import styles from "./page.module.css";

export default function BlogLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className={styles.page}>
      <a className={styles.skip} href="#blog-main">
        Skip to content
      </a>
      <header className={`landing-header ${styles.header}`}>
        <Link className="landing-brand" href="/" aria-label="Pitstop home">
          <Logo />
          <span>pitstop</span>
        </Link>
        <nav className="landing-nav" aria-label="Main navigation">
          <Link href="/blog" aria-current="page">
            Blog
          </Link>
          <Link href="/sign-in">Log in</Link>
          <Link
            className="landing-nav-cta"
            href="/sign-up?redirect_url=%2Fhome"
          >
            Get started
          </Link>
        </nav>
      </header>
      {children}
      <footer className={styles.footer}>
        <Link className="landing-brand" href="/" aria-label="Pitstop home">
          <Logo />
          <span>pitstop</span>
        </Link>
        <span>Make marketing feel manageable.</span>
        <Link href="/blog">
          All articles <span aria-hidden="true">↗</span>
        </Link>
      </footer>
    </div>
  );
}

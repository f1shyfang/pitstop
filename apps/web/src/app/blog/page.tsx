import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import workspacePreview from "../../../public/pitstop-workspace.png";
import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Blog — Pitstop",
  description: "Technical notes on the systems behind Pitstop.",
};

export default function BlogPage() {
  return (
    <main id="blog-main" className={styles.index}>
      <header className={styles.indexHeading}>
        <h1>The Pitstop blog</h1>
        <p>Technical notes on building Pitstop.</p>
      </header>
      <Link className={styles.featured} href="/blog/a-pitstop-on-marketing">
        <div className={styles.featureImage}>
          <Image
            src={workspacePreview}
            alt="The Pitstop marketing workspace"
            sizes="(max-width: 760px) 100vw, 60vw"
            priority
          />
        </div>
        <div className={styles.featureCopy}>
          <span className={styles.meta}>Pitstop · Engineering</span>
          <h2>A pitstop on marketing</h2>
          <p>
            Trust, relatability, and the pipeline behind Pitstop: learning from
            reference posts and evaluating what makes a useful draft.
          </p>
          <span className={styles.readLink}>
            Read the writeup <span aria-hidden="true">↗</span>
          </span>
        </div>
      </Link>
    </main>
  );
}

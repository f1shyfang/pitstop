import Image from "next/image";
import Link from "next/link";
import { Logo } from "@/components/fastlane/ui";
import workspacePreview from "../../public/pitstop-workspace.png";

export default function Home() {
  return (
    <main className="landing-page">
      <header className="landing-header">
        <Link className="landing-brand" href="/" aria-label="Pitstop home">
          <Logo />
          <span>pitstop</span>
        </Link>
        <nav className="landing-nav" aria-label="Main navigation">
          <Link href="/blog">Blog</Link>
          <Link href="/sign-in">Log in</Link>
          <Link
            className="landing-nav-cta"
            href="/sign-up?redirect_url=%2Fhome%2Fnew"
          >
            Get started
          </Link>
        </nav>
      </header>

      <section className="landing-hero">
        <div className="landing-copy">
          <p className="landing-kicker">
            <span /> Use the right message for each job
          </p>
          <h1>Every good marketing campaign needs a pitstop</h1>
          <p className="landing-intro">LinkedIn and X datasets now added.</p>
          <div className="landing-actions">
            <Link
              className="landing-primary"
              href="/sign-up?redirect_url=%2Fhome%2Fnew"
            >
              Start with Guido <span aria-hidden="true">↗</span>
            </Link>
            <Link className="landing-login" href="/sign-in">
              I already have an account
            </Link>
          </div>
        </div>

        <div className="landing-preview">
          <div className="preview-topline">
            <span className="preview-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>pitstop / home</span>
            <span className="preview-online">
              <i /> YOUR WORKSPACE
            </span>
          </div>
          <Image
            src={workspacePreview}
            alt="A look inside the Pitstop marketing workspace"
            width={1470}
            height={919}
            priority
          />
          <div className="preview-caption">
            <span className="preview-orbit" aria-hidden="true">
              ✳
            </span>
            <span>
              <strong>Your next move, made clearer.</strong>
              <small>Strategy, content, and momentum with Guido.</small>
            </span>
            <span className="preview-arrow" aria-hidden="true">
              ↗
            </span>
          </div>
        </div>
      </section>

      <section className="landing-details" aria-label="What Pitstop helps with">
        <p>From first thought to finished post</p>
        <div>
          <strong>Find your direction</strong>
          <span>Turn your goals into a plan you can act on.</span>
        </div>
        <div>
          <strong>Make work worth sharing</strong>
          <span>Shape ideas into posts, stories, and campaigns.</span>
        </div>
        <div>
          <strong>Keep it all together</strong>
          <span>
            Bring your brand, drafts, and next steps into one workspace.
          </span>
        </div>
      </section>

      <footer className="landing-footer">
        <Link className="landing-brand" href="/" aria-label="Pitstop home">
          <Logo />
          <span>pitstop</span>
        </Link>
        <span>Make marketing feel manageable.</span>
      </footer>
    </main>
  );
}

import Image from "next/image";
import Link from "next/link";
import { Logo } from "@/components/fastlane/ui";
import workspacePreview from "../../public/references/home.png";

export default function Home() {
  return (
    <main className="landing-page">
      <header className="landing-header">
        <Link className="landing-brand" href="/" aria-label="Slowlane home">
          <Logo />
          <span>slowlane</span>
        </Link>
        <nav className="landing-nav" aria-label="Main navigation">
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
            <span /> A calmer way to market
          </p>
          <h1>Make room for the work that moves you forward.</h1>
          <p className="landing-intro">
            Meet Relay: your marketing partner for finding the next good idea,
            shaping it into content, and keeping everything moving in one place.
          </p>
          <div className="landing-actions">
            <Link
              className="landing-primary"
              href="/sign-up?redirect_url=%2Fhome%2Fnew"
            >
              Start with Relay <span aria-hidden="true">↗</span>
            </Link>
            <Link className="landing-login" href="/sign-in">
              I already have an account
            </Link>
          </div>
          <p className="landing-note">
            A little more focus. A lot less busywork.
          </p>
        </div>

        <div className="landing-preview">
          <div className="preview-topline">
            <span className="preview-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>slowlane / home</span>
            <span className="preview-online">
              <i /> YOUR WORKSPACE
            </span>
          </div>
          <Image
            src={workspacePreview}
            alt="A look inside the Slowlane marketing workspace"
            width={2940}
            height={1838}
            priority
          />
          <div className="preview-caption">
            <span className="preview-orbit" aria-hidden="true">
              ✳
            </span>
            <span>
              <strong>Your next move, made clearer.</strong>
              <small>Strategy, content, and momentum with Relay.</small>
            </span>
            <span className="preview-arrow" aria-hidden="true">
              ↗
            </span>
          </div>
        </div>
      </section>

      <section
        className="landing-details"
        aria-label="What Slowlane helps with"
      >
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
        <Link className="landing-brand" href="/" aria-label="Slowlane home">
          <Logo />
          <span>slowlane</span>
        </Link>
        <span>Make marketing feel manageable.</span>
      </footer>
    </main>
  );
}

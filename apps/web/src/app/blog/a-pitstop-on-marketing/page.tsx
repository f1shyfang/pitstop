import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import styles from "../page.module.css";

const description =
  "Trust, relatability, and the pipeline behind Pitstop: learning from reference posts and evaluating what makes a useful draft.";
export const metadata: Metadata = {
  title: "A pitstop on marketing — Pitstop",
  description,
  openGraph: { type: "article", title: "A pitstop on marketing", description },
};
const contents = [
  ["introduction", "Introduction"],
  ["evaluations", "Evaluations"],
  ["architecture", "System architecture"],
  ["retrieval", "Retrieving references"],
  ["context", "Constructing context"],
  ["validation", "Generation & validation"],
  ["recovery", "Failure & recovery"],
  ["production-walkthrough", "Production walkthrough"],
  ["evaluation", "Evaluation protocol"],
] as const;
const stages = [
  ["Retrieve", "Authorized source posts", "Source + analysis revision"],
  ["Confirm", "Company facts and rules", "Versioned context"],
  ["Generate", "Three draft alternatives", "Independent checks"],
  ["Review", "Edit, validate, accept", "Exact-text export"],
] as const;

const productionScreenshots = [
  {
    file: "01-amazon-brand-kit.png",
    height: 824,
    alt: "Amazon’s saved company name and retail business summary in the production Brand Kit",
    caption:
      "Company context. Amazon’s public retail business details are saved in Brand Kit before drafting.",
  },
  {
    file: "02-real-post-reference.png",
    height: 891,
    alt: "Production chat showing space’s cited X post and its invitation-plus-call-to-action structure",
    caption:
      "Reference retrieval. A citation opens space’s imported post so its original wording and structure can be inspected.",
  },
  {
    file: "03-amazon-alternatives.png",
    height: 891,
    alt: "Guido generating three Amazon post alternatives from confirmed company context and the cited reference",
    caption:
      "Three alternatives. The conversation supplies Amazon’s confirmed context and asks for original drafts using the reference’s structure.",
  },
  {
    file: "04-amazon-final-post.png",
    height: 891,
    alt: "The selected Amazon draft refined into an invitation and a call to action in separate paragraphs",
    caption:
      "Refinement. The selected draft names Amazon explicitly and keeps the invitation and call to action in two short paragraphs.",
  },
  {
    file: "05-reopened-amazon-chat.png",
    height: 891,
    alt: "The saved production conversation reopened with the same final Amazon post",
    caption:
      "Saved history. Reopening the conversation preserves the final wording exactly.",
  },
] as const;

export default function ArticlePage() {
  return (
    <main id="blog-main" className={styles.article}>
      <header className={styles.articleHeading}>
        <Link className={styles.back} href="/blog">
          <span aria-hidden="true">←</span> Blog
        </Link>
        <h1>A pitstop on marketing</h1>
        <p className={styles.meta}>Pitstop</p>
      </header>
      <div className={styles.articleLayout}>
        <aside className={styles.contents}>
          <nav aria-label="In this article">
            {contents.map(([id, label]) => (
              <a key={id} href={`#${id}`}>
                {label}
              </a>
            ))}
          </nav>
        </aside>
        <article className={styles.body}>
          <section id="introduction">
            <h2>Introduction</h2>
            <p>
              For marketing to work, there needs to be a degree of trust as well
              as relatability. I think it’s been proven in a16z’s “Touch Grass”
              paper that there has been a significant erosion of trust arising
              from AI. So much so that in-person and field events convert so
              much more than mass propaganda.
            </p>
            <p>
              Another point is that consumers have developed a sixth sense for
              AI-generated content.
            </p>
            <p>
              Personally, I even had some posters that I made using Canva, and
              they were determined to be AI-generated when, in fact, they were
              not.
            </p>
            <p>Brutalist designs just don’t cut it anymore, I guess.</p>
            <p>
              The most tragic part was that the algorithm significantly limited
              the reach of said product.
            </p>
            <p>
              I also ran a similar experiment with a TikTok account where I
              purely used AI-generated UGC, and by the tenth video, I was stuck
              in zero-view jail.
            </p>
            <p>
              Which leads to my point: I believe that ten low-quality posts are
              not worth one good post with a lot of value add.
            </p>
            <p>
              My overarching thesis is that valuable content in underpriced
              video formats leads to a good strategic campaign. At least that’s
              the case for Instagram and short-form content. Sensory maxxing
              also helps.
            </p>
            <p>
              On other platforms, I think it’s more or less a big funnel.
              Maximize your reach at first. Starting discussions works very
              well. Then send out some educational content and some relatable
              content, like behind-the-scenes posts. Get them hooked on the
              problem, and then provide the solution.
            </p>
            <p>
              As such, I’ve built a pipeline that analyzes these strategies,
              qualitatively labels the data, picks out the best performers and
              strategies, and provides them to you.
            </p>
            <p>
              This leads to the question I wanted to test: how can you build a
              durable content machine, and what evals should you use?
            </p>
          </section>
          <section id="evaluations">
            <h2>Evaluations</h2>
            <p>
              We tested the model on two main aspects: retrieval of historical
              data and post structure. We also examined hallucination rates for
              company facts, along with the overall quality of the model’s
              output.
            </p>
            <p>
              This write-up describes the current pipeline for adapting
              references into single X posts, the controls around it, and the
              evaluation protocol.
            </p>
          </section>
          <section id="architecture">
            <h2>System architecture</h2>
            <p>
              The pipeline handles four steps: selecting a source, confirming
              context, running the model, and accepting a draft.
            </p>
            <figure className={styles.pipelineFigure}>
              <div className={styles.figureHeading}>
                From reference to draft
              </div>
              <ol className={styles.pipeline}>
                {stages.map(([name, action, output], index) => (
                  <li key={name}>
                    <span className={styles.stageNumber}>0{index + 1}</span>
                    <strong>{name}</strong>
                    <span>{action}</span>
                    <small>{output}</small>
                  </li>
                ))}
              </ol>
              <div className={styles.feedback}>
                If someone edits the text, the system checks it again before
                acceptance.
              </div>
              <figcaption>
                Figure 1. Each step records which source and context it used.
                Acceptance applies to one text revision.
              </figcaption>
            </figure>
            <p>
              Before using a source, the system checks access for the active
              company and its dataset workspace.
            </p>
          </section>
          <section id="retrieval">
            <h2>Retrieving references</h2>
            <p>
              The library can search by keyword, meaning, or both. Keyword
              search matches words in the query, while semantic search ranks
              posts by vector similarity. Hybrid search combines those ranked
              lists with reciprocal rank fusion.
            </p>
            <p>
              Source analysis stores classifications and the exact spans they
              refer to. The labels describe how the system reads a post.
            </p>
          </section>
          <section id="context">
            <h2>Constructing context</h2>
            <p>
              A reference can show how a post is put together, but it cannot
              supply facts about the company using it. The company’s identity,
              business summary, audience, voice, product context, and rules
              come from Brand Kit. Users can confirm or exclude facts, then add
              context for one draft without changing Brand Kit.
            </p>
            <p>
              The context contract keeps company facts separate from source
              references. Facts include the subject’s identity and permissions.
              Each source reference records its revision, content hash, and
              permission version so the worker can check that it is still
              current.
            </p>
            <figure className={styles.codeFigure}>
              <div className={styles.figureHeading}>A versioned reference</div>
              <pre>
                <code>{`type Ref = {
  id: string;
  revision: string;
  contentHash: string;
  permissionVersion: string;
};`}</code>
              </pre>
              <figcaption>
                Figure 2. A simplified reference contract. The ID alone cannot
                tell the worker whether the text or permissions have changed.
              </figcaption>
            </figure>
            <p>
              This matters when a source includes a personal story, customer
              result, or number. Its structure can guide a draft, but any such
              claim needs support from the company’s own context.
            </p>
          </section>
          <section id="validation">
            <h2>Generation & validation</h2>
            <p>
              A generation normally returns three alternatives and uses four
              model calls: one to write the drafts and one independent check for
              each. A worker runs the job with explicit configuration and a
              call allowance. Dispatched calls count against that allowance
              even if they fail or their outcome is uncertain.
            </p>
            <p>
              The system checks formatting separately from the model’s labels.
              It inspects the actual text for newlines, blank paragraphs, and
              list markers. A model calling something a list does not prove the
              text has the required format.
            </p>
            <details className={styles.methodology}>
              <summary>Why separate generation from checking?</summary>
              <p>
                Separate calls give each alternative its own check record and
                let the system recheck edits. That leaves a clear record of
                which text was proposed and which text was accepted. A model
                checker can still miss errors.
              </p>
            </details>
          </section>
          <section id="recovery">
            <h2>Failure & recovery</h2>
            <p>
              A source or company setting can change while a job waits or a
              person reviews a draft. Before each model call and before
              delivery, the worker checks the source, analysis, workspace
              binding, permissions, and company revision again. People can
              still read old chat text if a source goes stale, but they cannot
              reuse or export it.
            </p>
            <div className={styles.tableScroll}>
              <table className={styles.technicalTable}>
                <caption>Failure boundaries in the drafting workflow</caption>
                <thead>
                  <tr>
                    <th scope="col">Condition</th>
                    <th scope="col">System response</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Source or context changed</th>
                    <td>Block reuse or export; require current context.</td>
                  </tr>
                  <tr>
                    <th scope="row">Checked text is edited</th>
                    <td>Require validation and acceptance of the new text.</td>
                  </tr>
                  <tr>
                    <th scope="row">Provider outcome is unknown</th>
                    <td>Do not automatically retry the request.</td>
                  </tr>
                  <tr>
                    <th scope="row">Generation admission expires</th>
                    <td>
                      After 25 minutes, start a new draft to reconfirm context.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              If a provider response goes missing, the system cannot know
              whether the request ran. It does not resend the request
              automatically, which could otherwise start a duplicate operation.
            </p>
          </section>
          <section id="production-walkthrough">
            <h2>Production walkthrough: Amazon</h2>
            <p>
              These screenshots show a production chat run captured on 5
              November 2026. The example uses public facts about Amazon from
              its{" "}
              <a
                className={styles.inlineLink}
                href="https://www.aboutamazon.com/what-we-do/amazon-store"
                target="_blank"
                rel="noreferrer"
              >
                official store description
              </a>
              . The screenshots show the company context, the cited reference,
              three draft options, an edit, and the saved chat reopened.
            </p>
            <p className={styles.evidenceNote}>
              This run shows drafting in chat and the saved conversation
              history.
            </p>
            {productionScreenshots.map((screenshot, index) => {
              const src = `/blog/a-pitstop-on-marketing/amazon/${screenshot.file}`;
              return (
                <figure
                  key={screenshot.file}
                  className={styles.workspaceFigure}
                >
                  <a href={src} target="_blank" rel="noreferrer">
                    <Image
                      src={src}
                      alt={screenshot.alt}
                      width={1274}
                      height={screenshot.height}
                      sizes="(max-width: 900px) 100vw, 760px"
                      unoptimized
                    />
                  </a>
                  <figcaption>
                    Figure {index + 3}. {screenshot.caption}{" "}
                    <a
                      className={styles.inlineLink}
                      href={src}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open figure ${index + 3} at full size`}
                    >
                      Open full-size screenshot
                    </a>
                    .
                  </figcaption>
                </figure>
              );
            })}
          </section>
          <section id="evaluation">
            <h2>Evaluation protocol</h2>
            <p>
              The protocol measures classification, retrieval, and draft
              quality separately.
            </p>
            <div className={styles.tableScroll}>
              <table className={styles.technicalTable}>
                <caption>Planned measurements, not reported results</caption>
                <thead>
                  <tr>
                    <th scope="col">Component</th>
                    <th scope="col">Measurement</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Classification</th>
                    <td>
                      Taxonomy F1 and exact-span precision, recall, and F1
                      against adjudicated labels.
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Retrieval</th>
                    <td>
                      Keyword, semantic, and hybrid Recall@5 and nDCG@5 on
                      identical held-out queries.
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Grounding</th>
                    <td>
                      Answer coverage, abstention, and unsupported-claim rate
                      against source evidence.
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Drafting</th>
                    <td>
                      Blind review of baseline and reference drafts for
                      factuality, voice, originality, structure, and editing
                      effort.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              The flow covers single X posts and ends with accepted-text
              export.
            </p>
          </section>
        </article>
      </div>
    </main>
  );
}

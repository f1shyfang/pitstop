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
  ["limitations", "Limitations"],
  ["reflection", "Reflection"],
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
              not worth one good post with a lot of added value.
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
              This write-up follows the current reference-adaptation pipeline
              for single X posts. It describes implementation controls and an
              evaluation protocol; it does not report measured improvements in
              writing quality or engagement.
            </p>
          </section>
          <section id="architecture">
            <h2>System architecture</h2>
            <p>
              The pipeline separates source selection, context confirmation,
              model execution, and acceptance. Library and chat entry points use
              the same drafting service and worker. A chat response provides an
              entry point to drafting, rather than an alternative path around
              its checks.
            </p>
            <figure className={styles.pipelineFigure}>
              <div className={styles.figureHeading}>
                The reference-to-draft pipeline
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
                Edited text returns to validation before it can be accepted
                again.
              </div>
              <figcaption>
                Figure 1. Each transition carries source and context identity.
                Acceptance applies to a specific text revision.
              </figcaption>
            </figure>
            <p>
              Access is checked against both the active company and its bound
              dataset workspace. The binding must be enabled. This determines
              which source material can enter the workflow before the system
              considers its relevance to a brief.
            </p>
          </section>
          <section id="retrieval">
            <h2>Retrieving references</h2>
            <p>
              The library supports keyword, semantic, and hybrid retrieval.
              Keyword search provides lexical matches; semantic search ranks
              vector similarity. Hybrid retrieval combines ranked lists using
              reciprocal rank fusion. Filters narrow results by fields including
              topic, audience, tone, and content type.
            </p>
            <p>
              Source analysis records classifications and exact text spans.
              Those labels are interpretations of the post, rather than verified
              statements about the author’s intent. Observed engagement stays
              separate and is not a prediction of future performance.
            </p>
            <p>
              Selecting a reference fetches its complete text and current
              analysis again. A historical excerpt in a chat message is
              insufficient for adaptation. If the revision changed, the source
              is unavailable, or analysis is missing, drafting stops at that
              boundary.
            </p>
          </section>
          <section id="context">
            <h2>Constructing context</h2>
            <p>
              A reference supplies a compositional pattern, not facts about the
              company using it. Company identity, business summary, audience,
              voice, product context, and rules come from Brand Kit. Users
              confirm or exclude facts and can add context for an individual
              draft without changing Brand Kit.
            </p>
            <p>
              The context contract keeps these inputs distinct. Facts include
              subject identity and permissions. Source references include
              revision, content-hash, and permission-version fields so workers
              can check whether inputs remain valid.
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
                Figure 2. A simplified reference contract. An ID alone cannot
                establish that content and permissions are current.
              </figcaption>
            </figure>
            <p>
              This distinction matters when a source contains a personal
              anecdote, customer result, or numerical claim. Its structure can
              inform a draft, but the company needs its own supporting context
              for those statements. Long references require a confirmed
              condensed structure before adaptation.
            </p>
          </section>
          <section id="validation">
            <h2>Generation & validation</h2>
            <p>
              One generation normally produces three alternatives and consumes
              four model calls: one generator call and three independent checker
              calls. Execution runs through a worker with explicit configuration
              and call allowances. Failed or uncertain dispatched attempts still
              count towards that allowance.
            </p>
            <p>
              Validation applies to exact text. Checker receipts bind a draft to
              its policy, model, and context versions. Editing changes the text
              that was checked, so an edited revision must be validated and
              accepted again. Export uses the accepted text exactly.
            </p>
            <p>
              Formatting is checked separately from the model’s structural
              labels. Newlines, blank paragraphs, and list markers are
              properties of the actual output string. Calling a passage a list
              does not establish that the required structure is present.
            </p>
            <details className={styles.methodology}>
              <summary>Why separate generation from checking?</summary>
              <p>
                Separate checker calls provide per-alternative records and allow
                edited text to be checked again. This creates a reviewable
                boundary between proposed and accepted text. It does not
                establish that a model-based checker will detect every error.
              </p>
            </details>
          </section>
          <section id="recovery">
            <h2>Failure & recovery</h2>
            <p>
              Inputs can change while a job is queued or a draft is being
              reviewed. Workers recheck source, analysis, binding, permission,
              and company revisions before calls and delivery. Historical user
              text remains readable when sources become stale, while reuse and
              export are blocked.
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
              A lost provider response does not prove that an operation never
              executed. Avoiding automatic replay preserves that uncertainty
              instead of silently dispatching another request.
            </p>
          </section>
          <section id="production-walkthrough">
            <h2>Production walkthrough: Amazon</h2>
            <p>
              These screenshots follow a production chat run captured on 5
              November 2026. Amazon is the example company, using public facts
              from its{" "}
              <a
                className={styles.inlineLink}
                href="https://www.aboutamazon.com/what-we-do/amazon-store"
                target="_blank"
                rel="noreferrer"
              >
                official store description
              </a>
              . The reference comes from the real 233-post imported library. The
              sequence moves from company context and cited retrieval to three
              alternatives, refinement, and reopening the saved chat.
            </p>
            <p className={styles.evidenceNote}>
              This run demonstrates conversational drafting and saved history.
              The separate independent-checker, formal acceptance, and in-app
              export controls were not deployed for this capture. Nothing was
              published to X.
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
              The protocol separates classification, retrieval, and drafting
              quality. Frozen inputs include 80 classification posts, a 233-post
              retrieval corpus, 60 queries, and 30 fictional-company briefs.
              Development and held-out partitions keep tuning separate from
              final scoring.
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
              The drafting comparison specifies 180 variants: 30 briefs, two
              systems, and three alternatives per system. Two independent
              reviewers per variant produce 360 review rows before adjudication.
              Fixture hashes bind scoring to the exact inputs used.
            </p>
            <p className={styles.evidenceNote}>
              <strong>Evaluation status.</strong> The documented protocol has
              pending human annotations and live-model evaluation. Deterministic
              checks establish fixture integrity; they do not establish
              generation quality or engagement improvement.
            </p>
          </section>
          <section id="limitations">
            <h2>Limitations</h2>
            <p>
              The reference-adaptation flow described here supports single X
              posts and ends at accepted-text export. It does not establish
              publication to X. Live generation depends on enabled pilot
              configuration, workspace access, configured models, and a positive
              call allowance.
            </p>
            <p>
              Model-based checks remain fallible. Confirmed context can be
              incomplete, and a structurally useful reference can still be
              inappropriate for an audience. Human review remains necessary for
              factual claims, voice, and the decision to use the text.
            </p>
          </section>
          <section id="reflection">
            <h2>Reflection</h2>
            <p>
              The useful unit of work is a draft with traceable context, a
              validation record, and an explicit acceptance boundary. Keeping
              these as separate states makes it possible to reason about changes
              and recovery without losing the text a person reviewed.
            </p>
            <p>
              The next question is empirical: how much does reference adaptation
              improve usable output over a baseline given the same company
              facts? The evaluation protocol is designed to test that question.
              Until measurements are complete, these controls describe system
              behavior rather than evidence of a quality gain.
            </p>
          </section>
        </article>
      </div>
    </main>
  );
}

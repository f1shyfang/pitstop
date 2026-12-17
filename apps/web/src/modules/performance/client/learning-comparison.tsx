import {
  type CandidateExclusion,
  type ComparisonIssue,
  type LearningQuery,
  minimumEngagements,
  minimumImpressions,
} from "../domain/learning-comparison";

const exclusions: Record<CandidateExclusion, string> = {
  missing_impressions: "Impressions incomplete",
  missing_engagements: "Likes or comments incomplete",
  low_impressions: "Below the impression minimum",
  low_engagements: "Below the engagement minimum",
};
const issues: Record<ComparisonIssue, string> = {
  too_few: "The comparison needs at least two candidates.",
  definitions: "The metric definitions differ.",
  partitions: "The candidates do not cover matching sources and segments.",
  intervals: "The observations do not cover the same complete intervals.",
  tie: "The highest engagement rates are tied.",
  coverage: "Complete, current coverage could not be confirmed.",
};

function dimensionLabel(dimension: string | undefined) {
  switch (dimension) {
    case "campaignId":
      return "campaign ID";
    case "formatId":
      return "format ID";
    case "avatarId":
      return "avatar ID";
    default:
      return "matching ID";
  }
}

export function LearningComparison({
  query,
  status,
}: {
  query: LearningQuery;
  status: string;
}) {
  const { candidates, comparison } = query;
  if (!candidates)
    return <p className="muted">No comparison details were saved.</p>;
  return (
    <details className="section-space">
      <summary>
        Review comparison ({candidates.length}{" "}
        {candidates.length === 1 ? "candidate" : "candidates"})
      </summary>
      <p className="muted">
        This heuristic compares likes plus comments divided by impressions. It
        requires at least two candidates with matching sources, definitions and
        time periods. Each needs at least{" "}
        {minimumImpressions.toLocaleString("en-US")} impressions and{" "}
        {minimumEngagements} engagements. A tie for first place has no winner.
      </p>
      {query.from && query.to && (
        <p>
          Measured from <time dateTime={query.from}>{query.from}</time> up to{" "}
          <time dateTime={query.to}>{query.to}</time>.
        </p>
      )}
      {status !== "ready" && (
        <p>
          {status === "insufficient"
            ? "This comparison is insufficient."
            : "This is historical evidence."}{" "}
          It cannot support a new Planning handoff.
        </p>
      )}
      {!comparison && (
        <p>
          Only recorded totals are available. These older totals can include
          incomplete observations. A recorded zero may reflect missing data.
        </p>
      )}
      {comparison?.issues.map((reason) => (
        <p key={reason}>{issues[reason]}</p>
      ))}
      {comparison && comparison.unmappedRows > 0 && (
        <p>
          {comparison.unmappedRows} metric{" "}
          {comparison.unmappedRows === 1 ? "row" : "rows"} had no{" "}
          {dimensionLabel(query.dimension)} and could not be included.
        </p>
      )}
      {candidates.length > 0 && (
        <div className="table-scroll">
          <table aria-label="Recorded candidates">
            <thead>
              <tr>
                <th scope="col">Candidate</th>
                <th scope="col">Impressions</th>
                <th scope="col">Engagements</th>
                <th scope="col">Recorded exclusions</th>
              </tr>
            </thead>
            <tbody>
              {candidates.map((c) => (
                <tr key={c.id}>
                  <th scope="row">{c.id}</th>
                  <td>{c.impressions ?? "Unknown"}</td>
                  <td>{c.engagements ?? "Unknown"}</td>
                  <td>
                    {c.exclusions === undefined
                      ? "Unavailable"
                      : c.exclusions.length
                        ? c.exclusions
                            .map((code) => exclusions[code])
                            .join(", ")
                        : "None for this candidate"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

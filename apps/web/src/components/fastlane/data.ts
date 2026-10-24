export const audiences = [
  "Tech Enthusiasts and Hobbyists",
  "Students and Recent Graduates",
  "Non-Technical Business Professionals",
  "Aspiring Entrepreneurs",
];
export const angles = [
  "Find Your Co-Founder",
  "Sales Before Scale",
  "Beginner-Friendly",
  "Build the Impossible",
  "Real User Validation",
  "First-Time Shipping",
];
export const studioTabs: [string, string][] = [
  ["Overview", "/studio"],
  ["Create", "/studio/create"],
  ["Library", "/studio/library"],
  ["Influencers", "/studio/influencers"],
];
export const brandTabs: [string, string][] = [
  ["Profile", "/brand"],
  ["Products", "/brand/products"],
  ["Competitors", "/brand/competitors"],
  ["Demo videos", "/brand/demo-videos"],
  ["Photos and videos", "/brand/photos"],
];
export type Format = {
  name: string;
  slug: string;
  description: string;
  group: string;
  credits: number;
  needs?: string;
  preview: number;
};
const raw: [string, string, string, string?, number?][] = [
  ["Slideshow", "slideshow", "Multi-image carousel with captions"],
  ["Wall of Text", "wall-of-text", "Bold text on a plain background"],
  ["Cutting Fruit", "cutting-fruit", "Your text over a generated kitchen clip"],
  ["On a Walk", "on-a-walk", "Your text over a generated walking selfie"],
  [
    "Netflix Documentary",
    "netflix-documentary",
    "Your text over a generated interview clip",
  ],
  [
    "Talking Head UGC",
    "talking-head-ugc",
    "AI avatar speaks a script to camera",
  ],
  [
    "UGC + Reaction",
    "ugc-reaction",
    "Someone watches a clip making a claim, then looks up and answers it",
  ],
  [
    "Product Spokesperson",
    "product-spokesperson",
    "A character holds your product and talks about it",
    "a product image",
  ],
  [
    "Unboxing",
    "unboxing",
    "A creator opens the box and talks through the reveal",
    "a product image",
  ],
  [
    "Street Interview",
    "street-interview",
    "Impromptu street vox-pop that looks like unedited iPhone footage",
  ],
  [
    "Notes Green Screen",
    "notes-green-screen",
    "A presenter with a mic talks over an iOS Notes list",
  ],
  [
    "Speaking Hook & Demo",
    "speaking-hook",
    "Someone says the hook out loud, then your demo",
    "a demo video",
    64,
  ],
  [
    "Talking Head Green Screen",
    "talking-head-green-screen",
    "AI avatar composited into the corner of a demo video",
    "a demo video",
  ],
  [
    "Green Screen Mobile with App",
    "green-screen-mobile-app",
    "A presenter holding a phone with your app on screen",
    "an app",
    91,
  ],
  [
    "AI News Anchor",
    "news-anchor",
    "A news anchor breaks your customer's problem as tonight's top story",
  ],
  [
    "Ted Talk",
    "ted-talk",
    "An expert on a conference stage delivering one idea to a room",
  ],
  ["Podcast", "podcast", "Two-host podcast video with dialogue and captions"],
  [
    "Baby Podcast",
    "baby-podcast",
    "Two babies hosting a podcast, deadpan, about your product",
  ],
  [
    "Replying to Comment",
    "comment-reply",
    "A creator answers a viewer's comment selfie-style, with the TikTok or Instagram reply sticker on screen",
  ],
  [
    "Ask Me a Question",
    "ask-me-a-question",
    "A creator answers a follower's question selfie-style, with Instagram's question sticker on screen",
  ],
  [
    "Casual Car Ride",
    "casual-car-ride",
    "Two friends on a phone call, each filmed driving her own car",
  ],
  [
    "Yapper",
    "yapper",
    "Someone chatting to their front camera like a call with a friend about the problem your product fixed",
  ],
  [
    "Beginner, Intermediate, Expert",
    "three-takes",
    "Three people on a couch pass a mic, each with a sharper take",
  ],
  [
    "Two People in the Car",
    "two-people-car",
    "Two friends on a drive in split screen, the driver with the problem and the passenger with your product",
  ],
  [
    "Whiteboard Presenter",
    "whiteboard-explainer",
    "A person at a hand-drawn whiteboard explains your idea to camera",
    undefined,
    255,
  ],
  [
    "Claymation",
    "claymation",
    "Stop-motion clay ad with narration and captions",
  ],
  ["Lego", "lego", "Stop-motion Lego brick ad with narration and captions"],
  [
    "Barbie",
    "barbie",
    "Stop-motion fashion-doll ad with narration and captions",
  ],
  ["Felt", "felt", "Stop-motion felt ad with narration and captions"],
  [
    "Talking Objects",
    "talking-objects",
    "A niche object talks straight at the viewer to drive the point home",
  ],
  [
    "Talking Animals",
    "talking-animals",
    "An animal living an ordinary human day talks straight to camera",
  ],
  [
    "Talking Puppet",
    "talking-puppet",
    "A marionette puppet talks to camera while it gets on with its day",
  ],
  [
    "Skeleton",
    "skeleton",
    "Educational skeleton video with narration and captions",
  ],
  [
    "Studio Ghibli",
    "studio-ghibli",
    "Hand-painted anime short with a storyteller narrating",
  ],
  [
    "Zack D Films",
    "zack-d",
    "Multi-cut Zack D Films-style 3D animation that explains an idea through a metaphor or story",
  ],
  ["Comic", "comic", "Comic-book style video with narration and captions"],
  [
    "Paper Cutout",
    "paper-cutout",
    "Stop-motion paper cutout ad with narration and captions",
  ],
  [
    "Chalkboard",
    "chalkboard",
    "A hand draws a chalk explainer in sync with a human voiceover",
  ],
  [
    "Singing Ad",
    "singing-ad",
    "Animated character sings an original song about your product",
  ],
  [
    "Pixar",
    "pixar",
    "3D animated feature-style ad with narration and captions",
  ],
  [
    "Pixar Green Screen",
    "pixar-green-screen",
    "An animated expert in the corner explains while scenes change behind them",
  ],
  [
    "Video Hook & Demo",
    "video-hook-and-demo",
    "Hook clip + app demo stitched together",
    "a demo video",
    5,
  ],
  [
    "Character Swap",
    "character-swap",
    "Swap the character in a video using AI",
    "a source video",
    15,
  ],
  ["Custom", "custom", "Upload your own video or image", undefined, 5],
  [
    "Images",
    "ai?tab=images",
    "Generate a still from a prompt or a reference",
    undefined,
    2,
  ],
  [
    "Videos",
    "ai?tab=videos",
    "Animate a still into a short clip",
    undefined,
    48,
  ],
];
export const formats: Format[] = raw.map(
  ([name, slug, description, needs, credits], i) => ({
    name,
    slug,
    description,
    needs,
    credits: credits ?? (i < 2 ? 5 : 240),
    group:
      i < 5
        ? "Your words over a clip"
        : i < 25
          ? "A person on camera"
          : i < 41
            ? "Animated stories"
            : i < 44
              ? "Built from your footage"
              : "AI studio",
    preview: i,
  }),
);
export const postTitles = [
  "POV: your first rough launch gets real signups",
  "POV: your first messy launch gets real signups",
  "POV: Me pitching my messy first version to strangers",
  "POV: You join your first hackathon and suddenly you're talking to real users",
  "things to do in 7 days that can take your impossible idea from no way to real users",
  "POV: you hear your first stranger wants to try your unfinished idea",
  "unpopular opinion: stop looking for a technical co-founder",
  "Can't sleep? My brain: I can join harbourhack with zero coding experience",
  "POV: your co-founder says they’ve already talked to customers",
  "never done a hackathon or written code? harbourhack is built for you",
  "Me acting mysterious after 30 strangers saw my cold outreach",
  "Me at harbourhack because we’re building the impossible in seven days",
  "Me calling strangers because my landing page can’t get signups",
  "Give this idea to a builder, designer, and seller",
  "unpopular opinion: beginners should stop waiting to feel ready",
  "POV: you found a co-founder who actually ships",
  "telling builders their first customer matters more than their code",
  "You built the product, here's how to find out if anyone wants it",
  "your startup isn't pre-revenue, you're just avoiding customers",
  "unpopular opinion: you don't need an idea to start shipping",
  "HarbourHack: I know it's only day 3, but have you got 10 users?",
  "When HarbourHack says you don't need an idea, team, or experience",
  "you don't need to code to join a hackathon",
  "POV: harbourhack matches your idea with a co-founder who ships",
];
export type Post = {
  id: number;
  title: string;
  format: string;
  status: string;
  caption: string;
  date?: string;
};
export const initialPosts: Post[] = postTitles.map((title, id) => ({
  id,
  title,
  caption: title,
  format: [4, 6, 9, 14, 17, 18, 19, 22].includes(id) ? "Slideshow" : "Video",
  status: [5, 10, 17].includes(id)
    ? "Scheduled"
    : [8, 9, 11, 12, 13, 14, 20].includes(id)
      ? "Posted"
      : "Ready",
  date: [5, 10, 17].includes(id) ? "2026-09-16T01:04" : undefined,
}));
export const settingsGroups = [
  {
    title: "You",
    items: [
      ["Account", "Your name, email, sign-in and preferences.", "account"],
    ],
  },
  {
    title: "Workspace and plan",
    items: [
      ["Workspaces", "Switch, rename or add a workspace.", "workspaces"],
      ["Members", "Who works in this workspace with you.", "members"],
      [
        "Plan and spend",
        "Your plan, credits, storage and invoices.",
        "billing",
      ],
      ["Activity", "Everything that ran, and who ran it.", "activity"],
    ],
  },
  {
    title: "Senna",
    items: [
      [
        "What runs without you",
        "What Senna does alone and what waits for you.",
        "agent",
      ],
      [
        "Post choices",
        "Who appears, captions and how post text reads.",
        "post-choices",
      ],
      [
        "Post labels",
        "The AI and ad labels platforms show on posts.",
        "post-labels",
      ],
      ["Notifications", "Which emails and alerts you get.", "notifications"],
      ["Language", "The language your posts are written in.", "language"],
    ],
  },
  {
    title: "Connections",
    items: [
      [
        "Warmed accounts",
        "TikTok and Instagram accounts we warm up for you.",
        "warmed-accounts",
      ],
      [
        "Integrations",
        "Social accounts, ad accounts and your website.",
        "integrations",
      ],
      ["API", "Keys, and extra content made through the API.", "api"],
    ],
  },
];
export const brandFields = [
  {
    title: "Identity",
    fields: [
      ["Name", "harbourhack"],
      [
        "What you do",
        "HarbourHack is a Sydney-based go-to-market hackathon scheduled for 23–28 and 30 October 2026.",
      ],
      ["Country", "Australia"],
    ],
  },
  {
    title: "Offer",
    fields: [
      [
        "What you sell",
        "HarbourHack offers a structured seven-day hackathon experience that includes workshops, mentoring, team formation, product development, and dedicated time for user outreach and signup acquisition.",
      ],
      ["Price point", "Not set"],
      [
        "Why they choose you",
        "Participants gain hands-on experience in shipping a functional product, building a commercial case, and acquiring real user signups, all facilitated by expert mentorship and practical workshops.",
      ],
    ],
  },
  {
    title: "Avatars",
    fields: [
      ["Who buys", [...audiences].reverse().join(" · ")],
      ["Niche", "EdTech / courses / tutoring / coaching"],
    ],
  },
  {
    title: "Proof",
    fields: [
      ["Reviews", "None yet"],
      ["Figures", "None yet"],
      ["Stock and dates", "None yet"],
    ],
  },
  {
    title: "Look",
    fields: [
      [
        "Logo",
        "Senna has it on file and puts it in static ads where a logo fits.",
      ],
      ["Colours", "Navy"],
      ["Other links", "Not set"],
      ["Assets", "Not set"],
    ],
  },
];

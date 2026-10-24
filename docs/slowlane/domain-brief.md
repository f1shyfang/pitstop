I’d group **Fastlane into seven main business domains**, rather than frontend/backend or individual AI providers.

This is a **proposed product/domain model based on its public features**, not a verified description of its internal architecture.

## 1. Main product domains

The concepts in the last column are **suggested modelling concepts**, not confirmed database tables.

| Domain | Business responsibility | Fastlane features that fit here | Example domain concepts |
|---|---|---|---|
| **Brand & Product Knowledge** | Understand **what we are marketing** and how it should be represented. | Learning the product, colour palette and tone of voice from a website. [Fastlane](https://www.usefastlane.ai/) | `Brand`, `Product`, `BrandGuidelines` |
| **Market & Audience Intelligence** | Understand **who to target and what messaging could work**. | Competitor-ad research, customer-review analysis, audience opportunities and trend discovery. [Fastlane](https://www.usefastlane.ai/) | `Competitor`, `AudienceSegment`, `Trend`, `ResearchInsight` |
| **Campaign Strategy & Planning** | Decide **what marketing effort to run**. | Senna’s campaign planning and development of creative concepts for each campaign. [Fastlane](https://www.usefastlane.ai/) | `Campaign`, `Objective`, `CreativeBrief`, `MarketingAngle` |
| **Creative Production** | Produce **the actual marketing content**. | AI creator videos, product demos, static ads, slideshows, memes and consistent AI influencer personas. [Fastlane](https://www.usefastlane.ai/for/saas) | `Creative`, `Script`, `Persona`, `CreativeVariant`, `GenerationJob` |
| **Organic Publishing & Distribution** | Get content onto **social channels without buying ad placements**. | Scheduling and publishing across TikTok, Instagram Reels, YouTube Shorts and LinkedIn. [Fastlane](https://www.usefastlane.ai/for/saas) | `SocialAccount`, `ScheduledPost`, `Publication`, `ContentCalendar` |
| **Paid Advertising** | Execute **paid media campaigns**. | Launching generated ads into Ads Manager, including Meta campaigns. [Fastlane](https://www.usefastlane.ai/) | `AdAccount`, `PaidCampaign`, `AdSet`, `Ad`, `Budget` |
| **Performance & Optimisation** | Determine **what worked and what to do next**. | Creative performance metrics, signup/revenue attribution, identifying winners and feeding learning into subsequent content. [Fastlane](https://www.usefastlane.ai/) | `PerformanceSnapshot`, `Conversion`, `Attribution`, `Learning`, `OptimisationDecision` |

### The important boundaries

**Brand Knowledge versus Market Intelligence:** I would put facts about *your product and brand* in the first domain, and evidence about *customers, competitors and trends* in the second.

**Campaign Planning versus Paid Advertising:** I would make a campaign the overarching marketing initiative. A paid campaign is one way to execute it; organic posts are another. That prevents the entire product from being organised around Meta’s campaign model.

**Creative Production versus Publishing:** I would separate the content from its placements. One video could produce three organic publications and two paid ads. The video should not need to be regenerated or duplicated as a business object for each placement.

## 2. Supporting domains

These enable the marketing workflow without being the content-generation or optimisation engine.

| Supporting domain | What I would put inside it | Public product basis |
|---|---|---|
| **Identity, Workspaces & Access** | Users, workspace membership, permissions and separation between clients or brands. | Fastlane advertises separate client workspaces containing their own accounts, content and analytics. The permission model here is my proposed extension. [Fastlane](https://www.usefastlane.ai/for/marketing-agencies) |
| **Billing, Credits & Entitlements** | Subscriptions, credit balances, usage accounting and plan limits. | Its plans include generation credits and limits on campaigns, social accounts and workspaces. [Fastlane](https://www.usefastlane.ai/pricing) |
| **Social Account Provisioning** | Ordering and assigning supplied social accounts, separate from publishing through them. | Fastlane offers a marketplace of prepared—or “warmed”—TikTok and Instagram accounts. [Fastlane](https://www.usefastlane.ai/for/ai-ugc-ads) |

I would initially keep media-library management and AI personas **inside Creative Production**, rather than immediately making each a separate domain.

## 3. Where their AI agent fits

Fastlane describes **Senna** as the agent that works across brand research, campaign creation, production, launching and learning. [Fastlane](https://www.usefastlane.ai/)

Architecturally, **I would treat Senna as the workflow coordinator—not one enormous “AI domain.”** It would request actions from the business domains while each domain enforces its own rules.

For example, in this proposed design:

> Senna requests a campaign → Planning produces briefs → Creative Production generates assets → a human approves them → Publishing and Paid Advertising distribute them → Performance identifies results → Planning requests the next iteration.

Similarly, Fastlane’s **API and MCP interfaces** expose generation, scheduling and analytics to external agents. I would treat those as access interfaces to the same capabilities, not separate business domains. [Fastlane](https://www.usefastlane.ai/for/claude-code-projects)

## How I’d structure it for DDD

I would start with these as **modules in a modular monolith**, not seven independent microservices. The proposed ownership boundaries matter more initially than separate deployments.

The key distinction would be:

**Brand → Research → Plan → Create → Distribute → Measure → Improve**

Within that structure, I’d put the most domain-design effort into **turning research into creative briefs and turning performance results into better creative decisions**. Billing, authentication and infrastructure would support that loop rather than define the product.
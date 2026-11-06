---
name: Pitstop
description: A faithful authenticated Fastlane creative workspace.
colors:
  ground: "#f1eee8"
  paper: "#fffdfa"
  ink: "#191916"
  muted: "#696865"
  line: "#e5e2dd"
  accent: "#bb5727"
  field: "#f5f2ec"
  selected-tool: "#faebdc"
  danger: "#b13e2c"
typography:
  display:
    fontFamily: "Inter, Arial, sans-serif"
    fontSize: "30px"
    fontWeight: 600
    letterSpacing: "-0.04em"
  headline:
    fontFamily: "Inter, Arial, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.035em"
  title:
    fontFamily: "Inter, Arial, sans-serif"
    fontSize: "21px"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Inter, Arial, sans-serif"
    fontSize: "14px"
  label:
    fontFamily: "Inter, Arial, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.5
    letterSpacing: "0.09em"
rounded:
  tag: "6px"
  field: "10px"
  control: "11px"
  card: "17px"
  modal: "19px"
  shell: "21px"
  pill: "30px"
spacing:
  small-gap: "8px"
  shell-gap: "10px"
  control-inline: "16px"
  card-inset: "24px"
components:
  button-neutral:
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "10px 16px"
    typography: "{typography.body}"
  button-dark:
    textColor: "#fffdf9"
    rounded: "{rounded.control}"
    padding: "10px 16px"
  input:
    backgroundColor: "{colors.field}"
    textColor: "{colors.ink}"
    rounded: "{rounded.field}"
    padding: "11px 12px"
  tag:
    rounded: "{rounded.tag}"
    padding: "2px 7px"
  surface:
    rounded: "{rounded.card}"
    padding: "24px"
---

# Design System: Pitstop

## Overview

**Creative North Star: "The Pitstop Operating Desk"**

Pitstop is a warm, tactile operating desk for creative work. Its authenticated reference is the visual authority: paper-like panels, quiet dotted canvas, compact Inter labels, orange emphasis, and visibly raised controls. The interface keeps substantial navigation and working content together without turning the workspace into a marketing page.

This is an extracted implementation contract, not a redesign proposal. The source of truth is `src/app/globals.css` and `src/components/fastlane/`; reference evidence is in `.impeccable/review/`. The binding reproduction direction supplies the descriptive language below.

**Key Characteristics:**
- Warm white canvas and restrained orange emphasis.
- Raised controls with fine borders and inset highlights.
- Compact Inter hierarchy with dot-matrix instrument readouts.
- Distinct captured media previews and practical, persistent navigation.

## Colors

The palette combines warm paper neutrals with a restrained burnt-orange accent. Frontmatter values are normative and match the implementation.

### Primary

- **Burnt Orange** (`accent`): active navigation icons, goal markers, tool selections, focus outlines, and plan-status emphasis. The chat action uses its own warm orange gradient.

### Neutral

- **Warm Ground** (`ground`): outer shell and quiet hover surfaces.
- **Paper** (`paper`): main canvas and dialogs.
- **Warm Ink** (`ink`): headings and control text.
- **Soft Graphite** (`muted`): supporting text.
- **Paper Edge** (`line`): separators and card outlines.
- **Recessed Field** (`field`): input backgrounds.
- **Tool Wash** (`selected-tool`): orange-tinted tool selection.

Danger text uses the separate `danger` token. Captured preview media retain their own colors.

**The Accent Rule.** Orange identifies action and state; neutral surfaces carry the workspace.

## Typography

Inter is locally bundled in regular, medium, semibold, and bold weights, with Arial and sans-serif fallbacks. Page titles are compact and tightly tracked; supporting copy is quieter, with generous paragraph leading (1.6). Use the frontmatter hierarchy rather than scaling every title to a hero.

Home uses the display role; ordinary page titles use headline, section headings use title, and small uppercase labels use label. Component headings commonly use semibold (16px). Small supporting copy uses (12–13px). Home display sizes adapt from (29px) on mobile to (36px) on wide screens.

Instrument digits and the clock are SVG dot-matrix readouts, not ordinary body typography. DotGothic16 is available for small matrix-style labels; keep these accents subordinate to Inter.

## Layout

The viewport shell is a flex layout with an inset and gap (10px). A fixed-width sidebar (240px) sits beside a flexible, independently scrolling main panel. At intermediate widths the sidebar becomes (216px). Main content normally has an inset (24px 31px); Home uses a denser inset (20px 23px). The dotted canvas has a (14px) repeat with small warm-gray dots. Plain settings-style surfaces omit the texture.

The desktop Home pairs the next-action panel with instruments in a (40% / remaining width) grid. Forms, settings rows, calendars, card shelves, and builders use their own content-specific grids. At (1000px), major two-column layouts stack; at (700px), the sidebar becomes a scrim-backed drawer and the shell inset becomes (6px). Mobile panels reserve top space for the menu button, shelves use two columns, and page tabs scroll horizontally. Do not constrain the whole app to a centered marketing-page width.

The Post library uses a two-column result shelf until a post is opened, then places results beside the source breakdown. Reference and draft breakdowns use equal-width columns. At the library's narrow breakpoint (760px), results and comparisons stack in reading order, search controls wrap, and action rows expand to the available width. Keep both sides of a comparison in the document flow rather than hiding a side on mobile.

## Elevation & Depth

Depth is structural and tactile. Controls use a light vertical gradient, fine warm borders, layered short shadows, and white inset highlights. Cards use a subtler long shadow and inset edge; dialogs float above a translucent blurred scrim. Inputs feel recessed. Preserve these layers together rather than replacing them with a single large shadow. Exact reusable shadow values live in the sidecar and CSS.

**The Raised Control Rule.** Buttons and selected navigation appear pressable at rest, with a slight downward movement when pressed.

## Shapes

Corners are gently curved throughout: small tags, medium fields and controls, larger cards, and generous shell corners follow the frontmatter scale. Filters use fully rounded pill silhouettes. Dialogs use rounded corners; the right-side drawer is square-edged and fills the viewport height. Borders remain thin and warm. Media preview crops use rounded clipping within their own cards.

## Components

### Buttons

Neutral buttons use a pale raised gradient, medium Inter text, and the control radius. Dark buttons use a charcoal gradient with warm-white text. Hover darkens the surface; active presses down (1px). The orange chat action is a distinctive larger gradient control with an inset keycap. Disabled buttons reduce opacity (0.45). Focus uses an orange outline (2px), usually offset (4px).

### Chips

Filter pills share the raised control language; the selected filter becomes dark. Tool selections instead use a pale orange wash and orange outline. Small tags use a quiet warm fill, fine border, and compact text. Keep filter state visible through both fill and text treatment.

### Cards / Containers

General surfaces use the warm-white vertical gradient, fine line border, card radius, and standard inset. Metrics are smaller raised containers. Catalog cards contain distinct captured previews; source assets and capture provenance live in `public/media/PROVENANCE.json`. Keep preview aspect ratios and cover cropping appropriate to the displayed format.

### Inputs / Fields

Inputs have a recessed warm fill, warm border, field radius, and full available width. Placeholder text is softer brown-gray. Textareas may resize vertically. The composer nests a recessed message field inside an outlined, raised frame; its tools wrap on mobile. Keep the visible focus treatment and accessible field labels.

### Navigation

The sidebar combines a persistent workspace switcher, icon-and-label navigation, orange chat action, recent conversation, utility links, status, and account control. Active navigation is a raised neutral surface with an orange icon. Page tabs use a quiet selected wash. On mobile, the same navigation appears in a dismissible drawer.

### Pace Instrument

The Home pace instrument is a semicircular SVG dial with fine radial ticks, a warm-orange needle, a softly dotted center, and dot-matrix numbers. It is the system's signature information display. Metrics sit directly beneath it in three compact raised compartments.

### Dialogs and Feedback

Centered dialogs and right-side drawers retain paper surfaces, thin borders, and clear header separation. Toasts use a dark compact floating surface. Motion is short: control transitions (0.15s) and toast entry (0.2s); reduced-motion preferences disable animation, transitions, and smooth scrolling. Preserve clear plan-ended notices and distinguish local edits from unavailable external actions.

### Post Library and Drafting

The library carries the existing warm paper, ink, muted text and restrained orange into an editorial workspace. Its compact heading hierarchy and readable Inter body copy serve dense source text; tabular numerals align facet counts, engagement observations and character counts. The library root supplies the scoped control styles, so embedded drafting surfaces retain that ancestor.

Funnel stages form one counted filter group; content types form a separate group of compact pills. Dark fill and light text identify selected filters, with pressed-state semantics. Classification badges stay separate from observed engagement. Interpretation labels, explanations and quoted evidence accompany classifications rather than making category color imply certainty.

Original posts, evidence passages and draft text preserve line breaks and wrap long strings. Evidence uses a quiet field-colored block with a thin orange leading rule. Ordered breakdowns identify the role, purpose and source passage. Reference and draft breakdowns retain explicit headings; explanations and validation findings sit outside the editable post text.

Company context uses labeled fields and explicit confirmation checkboxes. Each alternative groups its editable text, character count, validation state and actions. Disabled actions remain visible, and saved changes, required validation, acceptance and revoked references have distinct text feedback. Buttons, fields, disclosure summaries and links retain the orange keyboard focus outline (2px, offset 3px); do not remove it when embedding this surface.

## Do's and Don'ts

### Do:

- **Do** reproduce the authenticated Fastlane reference before introducing new visual patterns.
- **Do** use raised neutral controls, dark selected pills, and orange focus outlines consistently.
- **Do** preserve the pace instrument and dot-matrix readouts as distinctive dashboard elements.
- **Do** use the corresponding extracted media asset and its provenance for each preview.
- **Do** keep plan-ended and unconnected-service states clear and actionable.

### Don't:

- **Don't** replace the warm canvas with a generic white dashboard or a dark theme.
- **Don't** substitute repeated artwork for distinct format and library media.
- **Don't** imply that a payment, generation, publication, or security action completed without its integration.
- **Don't** remove keyboard focus visibility or the mobile navigation drawer.

## Pitstop branding

The app name is Pitstop. The shared logo and browser icon use a solid, angular P with the original mark’s wide proportions, forward slant, and black/current-color treatment. Historical source references retain Fastlane attribution.

Guido assistant portraits use `/guido-avatar.webp`: a blue forklift portrait with a warm ivory background, circular crop, 24–30 px message/navigation size and 72 px welcome size. Assistant portraits accompany the Guido label; they are decorative for assistive technology when the name is already present.

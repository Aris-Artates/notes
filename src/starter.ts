/** First-run notes. They show the features and give the @ ranking something to rank. */
export const STARTER_NOTES: { path: string; content: string }[] = [
  {
    path: 'Welcome.md',
    content: `# Welcome to Sotto

Your notes are plain Markdown files. They live on this device first and work without a connection.

## Try these

- Tap the microphone and talk. Tap **Title**, **Header**, **Paragraph** or **Bullet** as you go, and your words land in that kind of block.
- Type \`@\` here, or tap **Mention** while recording, to link another note. The list is sorted by what you are writing about.
- Open [[Weekly Planning]], then its links, to see what points where.
- Search finds words in every note. On a keyboard, press \`Ctrl K\`.

## When you are ready

Sign in to sync with your other devices and share groups of notes with people. On a computer you can also link a folder, and every note becomes a file you can open anywhere.

#getting-started
`,
  },
  {
    path: 'Meetings/Weekly Planning.md',
    content: `# Weekly Planning

## Agenda

- Launch date and what is still open in [[Product Roadmap]]
- Numbers for the [[Budget Review]]
- Findings from [[Interview Summaries]]

#meeting #planning
`,
  },
  {
    path: 'Projects/Product Roadmap.md',
    content: `# Product Roadmap

## Launch in March

- Finish the voice composer
- Offline sync on phones

## Later

- Shared templates

#product #launch
`,
  },
  {
    path: 'Projects/Budget Review.md',
    content: `# Budget Review

## Spending this quarter

- Research participants
- Design contractor

#finance #budget
`,
  },
  {
    path: 'Research/Interview Summaries.md',
    content: `# Interview Summaries

## What people told us

- They think out loud, then lose the thought before they can type it
- They want links between notes without breaking their flow

#research #interviews
`,
  },
  {
    path: 'People/Design Team.md',
    content: `# Design Team

## Working on

- Mobile recording controls for the [[Product Roadmap]]

#people #design
`,
  },
  {
    path: 'Retrospective Ideas.md',
    content: `# Retrospective Ideas

## Questions

- What should we start with next time?
- Which meetings could be a note?

#retrospective #meeting
`,
  },
]

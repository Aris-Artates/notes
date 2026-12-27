/** The user guide. Shown in the app, and written to docs/guide.md. Each GIF has at most three steps. */
export interface GuideTopic {
  id: string
  title: string
  steps: string[]
  notes?: string[]
}

export const GUIDE: GuideTopic[] = [
  {
    id: 'sign-in',
    title: 'Create your account',
    steps: ['Select “Sign in to sync”.', 'Select “Continue with Google”, then choose your account.', 'Your name appears at the bottom left. Your notes now sync.'],
    notes: [
      'On a phone, select “Notes” first to see this.',
      'There is no separate sign-up. Signing in with Google for the first time creates your account.',
      'Notes already on this device come with you. You can also use Sotto without an account; notes then stay on this device.',
    ],
  },
  {
    id: 'record',
    title: 'Record your first note',
    steps: ['Select the microphone.', 'Talk. Grey words can still change; solid words are settled.', 'Select “Insert” to put the text in your note.'],
    notes: [
      'The first time, your browser asks to use the microphone. Choose Allow.',
      'Grey words need Chrome or Edge on a computer. In other browsers the text appears a few seconds after you pause.',
      'Shortcut: Alt+V. To start a separate note, choose “Into a new note” at the top of the panel.',
    ],
  },
  {
    id: 'format',
    title: 'Add titles and lists while you talk',
    steps: ['Select “Title”, then say the title.', 'Select “Bullet”, then say the first point.', 'Pause, and the next point starts a new bullet.'],
    notes: ['You can select a button in the middle of a sentence. The text splits at the word you were saying.', 'Shortcuts: Alt+1 to Alt+4 for the four kinds of text, Alt+5 to mention a note.'],
  },
  {
    id: 'whisper',
    title: 'Get more accurate voice typing',
    steps: ['Select the microphone.', 'Pause the recording. The list only opens while it is paused.', 'Open the list at the bottom left and choose “Whisper”.'],
    notes: [
      'Whisper needs an account, so sign in first. If the list already says Whisper, there is nothing to change.',
      'Your recording goes to the server and its transcription service. In Chrome and Edge, the grey words also use the browser’s own speech service.',
      'Each person gets 20 Whisper requests a day. A long recording uses about one every 25 seconds. After that, Chrome and Edge go on with the browser’s own voice typing.',
      'If Whisper is greyed out, it is not set up on this site.',
    ],
  },
  {
    id: 'link',
    title: 'Link one note to another',
    steps: ['Type @ where you want the link.', 'Type part of the note’s name.', 'Press Enter to add the link.'],
    notes: ['While recording, select “Mention” and say the name instead.', 'The Links panel shows which notes point to the one you are reading.'],
  },
  {
    id: 'folder',
    title: 'Keep your notes in your own folder',
    steps: ['Open Settings.', 'Under “Folder on this computer”, select “Choose a folder”.'],
    notes: [
      'Works in Chrome and Edge on a computer. Your browser asks you to pick a folder and allow changes.',
      'Every note becomes a .md file there, and changes go both ways.',
      'If you are signed in, your notes still sync to your account as well.',
    ],
  },
  {
    id: 'share',
    title: 'Share notes with other people',
    steps: ['Select the space name at the top left, then “New group…”.', 'Name the group and select “Create group”.', 'Enter their Google email and select “Send invitation”.'],
    notes: ['You need to be signed in. On a phone, select “Notes” first to see the space name.', 'If the invitation could not be emailed, select “Copy link” and send it to them yourself.', 'An invitation works once, for 14 days, and only for the email you entered.', 'Your personal notes stay private. Only notes in the group are shared.'],
  },
]

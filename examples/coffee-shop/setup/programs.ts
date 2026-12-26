import type { ProgramName } from './settings.ts'

/** A vendor's agent program, and how to use it on a machine without a browser */
export interface AgentProgram {
  title: string
  subscription: string
  /** On npm. The version is the one whose `--help` the arguments below were read from */
  package: string
  version: string
  /** Whether npm has to run the package's install script, which it otherwise may refuse */
  hasInstallScript: boolean
  /** Name of its file in the `bin` folder of `ProgramPlaces.programs` */
  binary: string
  signIn: { arguments: string[]; instructions: string }
  /** Exits with 0 when somebody is signed in, and with another code when nobody is */
  checkSignIn: { arguments: string[] }
  signOut: { arguments: string[] }
  /**
   * Answers one prompt, which it reads from stdin, and writes one JSON object per line to stdout.
   * These arguments alone do not confine it: whoever runs it also has to name the tools it may use.
   * Never run against the vendor by this project
   */
  answerPrompt: { arguments: string[] }
  /** What the vendor says about signing in with a subscription and about API keys */
  terms: string
}

export interface ProgramPlaces {
  /** npm prefix the programs are installed under */
  programs: string
  /** Their home folder, where they keep their sign-in. Nothing here ever reads it; a sign-out empties it */
  home: string
}

/** The two Docker volumes in inf/docker-compose.yml */
export const programPlaces: ProgramPlaces = { programs: '/agent-cli', home: '/agent-home' }

/**
 * The programs that can answer in the browser
 *
 * Codex is not one of them. It has no option that takes away all of its own tools, and no documented one for
 * the tool that edits files, so nothing shows that it would use the shop's tools alone.
 */
export const programs: Record<ProgramName, AgentProgram> = {
  'claude-code': {
    title: 'Claude Code',
    subscription: 'Claude',
    package: '@anthropic-ai/claude-code',
    version: '2.1.358',
    hasInstallScript: true,
    binary: 'claude',
    // https://code.claude.com/docs/en/troubleshoot-install#oauth-login-fails-in-wsl2-ssh-or-containers
    signIn: {
      arguments: ['auth', 'login', '--claudeai'],
      instructions:
        'Open the address it prints in your browser, sign in, and paste the code you get back here.',
    },
    // Both: https://code.claude.com/docs/en/cli-reference#cli-commands
    checkSignIn: { arguments: ['auth', 'status'] },
    signOut: { arguments: ['auth', 'logout'] },
    // Not `--bare`: with it Claude Code takes an API key only and ignores the subscription
    answerPrompt: {
      arguments: [
        '--print',
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--no-session-persistence',
      ],
    },
    terms: 'https://code.claude.com/docs/en/legal-and-compliance',
  },
}

/** The whole environment a program gets, so no key of the developer reaches it */
export function programEnvironment(places: ProgramPlaces = programPlaces): Record<string, string> {
  return {
    HOME: places.home,
    PATH: `${places.programs}/bin:/usr/local/bin:/usr/bin:/bin`,
    LANG: 'C.UTF-8',
    // The version is the one in this file
    DISABLE_AUTOUPDATER: '1',
  }
}

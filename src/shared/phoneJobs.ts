// What passes between the agent in the cloud and the phone that runs its
// programs (src/worker/phoneJobs.ts, src/app/remote/python.ts).

export type PhoneJobFile = { path: string; url: string; bytes: number }

/** One program, as the phone that takes it gets it. */
export type PhoneJob = {
  code: string
  /** Pictures to send back, small enough for a model to look at. */
  look: string[]
  /** What the program itself may take, without loading Python and its packages. */
  seconds: number
  files: PhoneJobFile[]
  /** Files that are too large together to come along. */
  left: number
}

export type PhoneJobResult = { output: string; error?: string; images?: { name: string; dataUrl: string }[] }

/** A phone that says nothing for so long is gone. */
export const JOB_SILENCE = 45_000
export const JOB_BEAT = 10_000
/** What one program may take along, and what it may write. */
export const MAX_JOB_BYTES = 30 * 1024 * 1024
export const MAX_JOB_FILES = 400
export const MAX_JOB_SAVED = 40

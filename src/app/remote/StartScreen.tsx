import { Laptop, UserRound } from 'lucide-react'

import { Mark } from '../components/Shell'
import { SignIn, useSignInOptions } from '../components/SignIn'
import { Button, Spinner } from '../components/ui'

type Props = {
  /** Missing where no agent can work in the phone itself. */
  onGuest?: () => void
  onSignedIn: () => void
  onComputer: () => void
  /** Why the last try did not work. */
  problem?: string
}

/** The first start on a phone: as a guest in the phone itself, with an account, or with the person's computer. */
export function StartScreen({ onGuest, onSignedIn, onComputer, problem }: Props) {
  const options = useSignInOptions()
  const wide = 'h-12 w-full max-w-[340px] text-[15px]'
  const note = 'mt-2.5 max-w-[340px] text-[12px] leading-relaxed text-faint'
  // Without accounts the other ways come first, and no dead end is shown.
  const closed = options && !options.open && !options.problem
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[400px] flex-col items-center justify-center bg-bg px-6 py-10 text-center">
      <Mark size={44} />
      <h1 className="mt-5 text-[26px] font-semibold tracking-[-0.025em]">Welcome to Sir Code</h1>
      {!closed && (
        <>
          <p className="mt-2 max-w-[320px] text-[14px] leading-relaxed text-muted">With an account your chats are the same on all your devices.</p>
          <div className="mt-8 flex min-h-11 w-full justify-center">{options ? <SignIn options={options} onDone={onSignedIn} /> : <Spinner />}</div>
          <p className="my-6 flex w-full max-w-[340px] items-center gap-3 text-[12px] text-faint before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">or</p>
        </>
      )}
      {onGuest && (
        <>
          <Button variant={closed ? 'primary' : 'secondary'} className={closed ? `mt-9 ${wide}` : wide} onClick={onGuest}>
            <UserRound /> Continue as a guest
          </Button>
          <p className={note}>It works on this phone, with your own API key. Your chats and keys stay here. You can make an account later.</p>
        </>
      )}
      <Button variant={closed && !onGuest ? 'primary' : 'secondary'} className={`mt-5 ${wide}`} onClick={onComputer}>
        <Laptop /> Connect to your computer
      </Button>
      <p className={note}>It works there, with your files and programs, while the computer is on.</p>
      {problem && (
        <p role="alert" className="mt-5 max-w-[340px] text-[13px] leading-relaxed text-danger">
          {problem}
        </p>
      )}
      {closed && <p className={`${note} mt-7`}>Accounts are not open yet.</p>}
    </main>
  )
}

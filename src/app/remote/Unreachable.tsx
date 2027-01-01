import { ConnectionBar } from './ConnectionBar'
import { useRemote } from './session'

/** The computer has not answered yet and nothing is kept here to show. */
export function Unreachable({ message }: { message: string }) {
  const remote = useRemote()
  return (
    <div className="flex min-h-dvh flex-col">
      <ConnectionBar />
      <div className="grid flex-1 place-items-center p-6 text-center">
        <div className="max-w-xs">
          <h1 className="text-[20px] font-semibold tracking-tight">{remote?.transport.kind === 'cloud' ? 'Waiting for the service' : `Waiting for ${remote?.computer ?? 'your computer'}`}</h1>
          <p className="mt-2 text-[14px] leading-relaxed text-muted">{remote?.state === 'online' ? message : 'Your chats appear as soon as it is connected.'}</p>
        </div>
      </div>
    </div>
  )
}

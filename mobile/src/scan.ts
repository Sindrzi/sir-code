import jsQR from 'jsqr'

const SIZE = 640
const LOOK_EVERY = 120

/**
 * Reads a QR code with the web view's own camera: nothing leaves the phone and
 * Google Play Services are not needed. Null when the person closed it.
 */
export function scanCode(onBack: (listener: () => boolean) => () => void): Promise<string | null> {
  return new Promise((resolve) => {
    const screen = document.createElement('div')
    screen.setAttribute('role', 'dialog')
    screen.setAttribute('aria-modal', 'true')
    screen.setAttribute('aria-label', 'Scan the code')
    screen.className = 'fixed inset-0 z-[70] flex flex-col bg-black text-white'
    screen.innerHTML = `
      <div class="relative min-h-0 flex-1 overflow-hidden">
        <video class="size-full object-cover" playsinline muted></video>
        <div class="absolute left-1/2 top-1/2 size-[min(70vw,320px)] -translate-x-1/2 -translate-y-1/2 rounded-card border-2 border-white/80"></div>
      </div>
      <div class="flex flex-col items-center gap-4 p-6 text-center">
        <p class="text-[14px] leading-relaxed" role="status">Point the camera at the code on your computer.</p>
        <button type="button" class="h-11 rounded-control border border-white/40 px-6 text-[14px] font-medium">Close</button>
      </div>`
    const video = screen.querySelector('video')!
    const text = screen.querySelector('p')!
    let stream: MediaStream | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let open = true

    const finish = (value: string | null) => {
      if (!open) return
      open = false
      clearTimeout(timer)
      stream?.getTracks().forEach((track) => track.stop())
      offBack()
      screen.remove()
      resolve(value)
    }
    const offBack = onBack(() => {
      finish(null)
      return true
    })
    const button = screen.querySelector('button')!
    button.onclick = () => finish(null)
    document.body.appendChild(screen)
    button.focus()

    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = SIZE
    const context = canvas.getContext('2d', { willReadFrequently: true })!
    const look = () => {
      if (!open) return
      const side = Math.min(video.videoWidth, video.videoHeight)
      if (side) {
        context.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, SIZE, SIZE)
        const found = jsQR(context.getImageData(0, 0, SIZE, SIZE).data, SIZE, SIZE)
        if (found?.data) return finish(found.data)
      }
      timer = setTimeout(look, LOOK_EVERY)
    }

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } })
      .then(async (camera) => {
        stream = camera
        if (!open) return camera.getTracks().forEach((track) => track.stop())
        video.srcObject = camera
        await video.play()
        look()
      })
      .catch((error: unknown) => {
        const blocked = error instanceof DOMException && error.name === 'NotAllowedError'
        text.textContent = blocked
          ? 'Sir Code may not use the camera. Allow it in the settings of your phone, or paste the link instead.'
          : 'The camera could not be opened. Paste the link instead.'
      })
  })
}

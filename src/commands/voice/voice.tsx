import type { LocalJSXCommandCall } from '../../types/command.js'
import { VoiceMenu } from '../../components/Voice/VoiceMenu.js'

export const call: LocalJSXCommandCall = async onDone => {
  return (
    <VoiceMenu
      onDone={message => onDone(message, { display: 'system' })}
    />
  )
}

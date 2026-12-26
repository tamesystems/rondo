import { describe, expect, it } from 'vite-plus/test'

import {
  buildHardwareScannerModuleKt,
  buildLabelPrinterModuleKt,
} from '../plugins/withE1HardwareAndMdm.ts'
import { buildIosEnterpriseModuleSwift } from '../plugins/withE1IosEnterprise.ts'

describe('generated printer and scanner transports', () => {
  it('continues a short accessory write at the first unsent byte and bounds the wait', () => {
    const swift = buildIosEnterpriseModuleSwift()
    expect(swift).toContain('ptr.advanced(by: offset)')
    expect(swift).toContain('payload.count - offset')
    expect(swift).toContain('offset += written')
    expect(swift).toContain('if offset == payload.count')
    expect(swift).toContain('PRINTER_BT_INCOMPLETE')
    expect(swift).toContain('Timer.scheduledTimer')
  })

  it('interrupts a blocked TCP write by closing its socket from a watchdog', () => {
    const kt = buildLabelPrinterModuleKt('org.example')
    expect(kt).toMatch(/watchdog\.schedule\(\{[^}]*socket\.close\(\)/)
    expect(kt).toContain('alarm.cancel(false)')
    expect(kt).toContain('SocketTimeoutException')
  })

  it('requires a matching DataWedge configuration result before confirming provisioning', () => {
    const kt = buildHardwareScannerModuleKt('org.example', 'scan.zebra', 'scan.honeywell')
    const provisionBody = kt.slice(kt.indexOf('fun provisionDataWedgeProfile'))
    expect(provisionBody).toContain('"SEND_RESULT", "COMPLETE_RESULT"')
    expect(provisionBody).toContain('getStringExtra("COMMAND_IDENTIFIER")')
    expect(provisionBody).toContain('rows.all { row ->')
    expect(provisionBody).toContain('row.getString("RESULT") == "SUCCESS"')
    expect(provisionBody).toContain('codes.all { it == "SUCCESS" }')
    expect(provisionBody).toContain('main.postDelayed(resultReceiver, 5000)')
    expect(provisionBody).not.toContain('promise.resolve(true)')
  })

  it('refuses an unsubscribed scan action before sending any configuration', () => {
    const kt = buildHardwareScannerModuleKt('org.example', 'scan.zebra', 'scan.honeywell')
    expect(kt).toMatch(
      /if \(intentAction != ZEBRA_ACTION && intentAction != HONEYWELL_ACTION\) \{\s*promise.resolve\(false\)\s*return/,
    )
  })
})

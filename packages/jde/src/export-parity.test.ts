import { describe, expect, it } from 'vite-plus/test'

import * as durableExpo from '@tamesystems/durable-effects/expo-sqlite'
import * as durableIdb from '@tamesystems/durable-effects/indexeddb'
import * as durableRoot from '@tamesystems/durable-effects'
import * as durableNode from '@tamesystems/durable-effects/node-sqlite'
import * as durableTesting from '@tamesystems/durable-effects/testing'
import * as floorGeo from '@tamesystems/floor-io/geo'
import * as floorRoot from '@tamesystems/floor-io'
import * as floorRfid from '@tamesystems/floor-io/rfid'
import * as floorScale from '@tamesystems/floor-io/scale'
import * as floorSig from '@tamesystems/floor-io/signature'
import * as floorZpl from '@tamesystems/floor-io/zpl'
import * as aisRoot from '@tamesystems/jde-ais'
import * as classicPageRoot from '@tamesystems/jde-classic-page'
import * as jasRoot from '@tamesystems/jde-jas'
import * as orchAnalyze from '@tamesystems/jde-orchestrator/analyze'
import * as orchRoot from '@tamesystems/jde-orchestrator'
import * as orchStudio from '@tamesystems/jde-orchestrator/studio'
import * as orchStudioRead from '@tamesystems/jde-orchestrator/studio/read'
import * as testingMsw from '@tamesystems/jde-testing/msw'
import * as testingNode from '@tamesystems/jde-testing/node'
import * as testingRoot from '@tamesystems/jde-testing'
import * as wireRoot from '@tamesystems/jde-wire'
import * as wireZod from '@tamesystems/jde-wire/zod'

import * as jdeAis from './ais.ts'
import * as jdeClassicPage from './classic-page.ts'
import * as jdeDurableExpo from './durable-expo-sqlite.ts'
import * as jdeDurableIdb from './durable-indexeddb.ts'
import * as jdeDurableNode from './durable-node-sqlite.ts'
import * as jdeDurableTesting from './durable-testing.ts'
import * as jdeDurable from './durable.ts'
import * as jdeFloorGeo from './floor-geo.ts'
import * as jdeFloorRfid from './floor-rfid.ts'
import * as jdeFloorScale from './floor-scale.ts'
import * as jdeFloorSig from './floor-signature.ts'
import * as jdeFloorZpl from './floor-zpl.ts'
import * as jdeFloor from './floor.ts'
import * as jdeJas from './jas.ts'
import * as jdeOrchAnalyze from './orchestrator-analyze.ts'
import * as jdeOrchStudioRead from './orchestrator-studio-read.ts'
import * as jdeOrchStudio from './orchestrator-studio.ts'
import * as jdeOrch from './orchestrator.ts'
import * as jdeTestingMsw from './testing-msw.ts'
import * as jdeTestingNode from './testing-node.ts'
import * as jdeTesting from './testing.ts'
import * as jdeWireZod from './wire-zod.ts'
import * as jdeWire from './wire.ts'

describe('Wave GC-8.2 mechanical @tamesystems/jde export-by-export parity', () => {
  const pairs: readonly [string, Record<string, unknown>, Record<string, unknown>][] = [
    ['wire', wireRoot, jdeWire],
    ['wire/zod', wireZod, jdeWireZod],
    ['ais', aisRoot, jdeAis],
    ['jas', jasRoot, jdeJas],
    ['durable', durableRoot, jdeDurable],
    ['durable/node-sqlite', durableNode, jdeDurableNode],
    ['durable/indexeddb', durableIdb, jdeDurableIdb],
    ['durable/expo-sqlite', durableExpo, jdeDurableExpo],
    ['durable/testing', durableTesting, jdeDurableTesting],
    ['floor', floorRoot, jdeFloor],
    ['floor/geo', floorGeo, jdeFloorGeo],
    ['floor/rfid', floorRfid, jdeFloorRfid],
    ['floor/scale', floorScale, jdeFloorScale],
    ['floor/signature', floorSig, jdeFloorSig],
    ['floor/zpl', floorZpl, jdeFloorZpl],
    ['orchestrator', orchRoot, jdeOrch],
    ['orchestrator/analyze', orchAnalyze, jdeOrchAnalyze],
    ['orchestrator/studio', orchStudio, jdeOrchStudio],
    ['orchestrator/studio/read', orchStudioRead, jdeOrchStudioRead],
    ['testing', testingRoot, jdeTesting],
    ['testing/msw', testingMsw, jdeTestingMsw],
    ['testing/node', testingNode, jdeTestingNode],
    ['classic-page', classicPageRoot, jdeClassicPage],
  ]

  it.each(pairs)(
    're-exports every runtime symbol identically for %s',
    (_name, upstream, wrapper) => {
      const upstreamKeys = Object.keys(upstream).toSorted()
      const wrapperKeys = Object.keys(wrapper).toSorted()
      expect(wrapperKeys).toEqual(upstreamKeys)
      for (const key of upstreamKeys) {
        expect(wrapper[key]).toBe(upstream[key])
      }
    },
  )

  it('exposes no write or execute symbol from orchestrator/studio/read', () => {
    const names = Object.keys(jdeOrchStudioRead)
    expect(names).toContain('createStudioReadClient')
    expect(names.filter((name) => /write|execut|conflict|outgoing/i.test(name))).toEqual([])
  })
})

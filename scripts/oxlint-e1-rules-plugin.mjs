// Custom Oxlint rules for Rondo Classic Pages and handheld targets:
// - e1-rules/no-process-env: keep env reads at config/build boundaries, never in browser runtime code.
// - e1-rules/no-tls-disable: never disable TLS verification in production or tooling code.
// - e1-rules/operator-copy-hygiene: enforce specific button labels, Unicode ellipsis, and actionable errors.
// - e1-rules/no-hidden-file-input: never hide file upload inputs with `display: 'none'` (breaks keyboard focus).
// - e1-rules/no-blocking-multi-fetch-in-ui: prevent Promise.all waterfalls across multiple fetches in UI `.tsx` files.
// - e1-rules/no-hidden-loading-in-empty-branch: prevent loading flags from only rendering when empty without `aria-busy`.
// - e1-rules/no-raw-native-controls: enforce @tamesystems/rondo-ui primitives instead of raw <select>, <dialog>, or non-file <input> elements.
// - e1-rules/no-adhoc-toggle-or-tab: enforce <ToggleButton> (pressed controls), <Button ariaExpanded> (disclosures), and <SegmentedControl role="tablist"> (WAI-ARIA tabs).

const vagueButtonLabels = new Set(['ok', 'proceed', 'execute', 'yes'])
const genericErrorCopy = /^(?:something went wrong|invalid input)[.!]?$/i
const copyPropNames = new Set([
  'label',
  'title',
  'headline',
  'guidance',
  'message',
  'description',
  'error',
  'warning',
  'placeholder',
])

function keyName(node) {
  if (!node) {
    return null
  }
  if (node.type === 'Identifier') {
    return node.name
  }
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  return null
}

function staticString(node) {
  if (!node) {
    return null
  }
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  if (node.type === 'JSXExpressionContainer') {
    return staticString(node.expression)
  }
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value?.cooked ?? null
  }
  return null
}

const noProcessEnv = {
  meta: {
    type: 'problem',
    messages: {
      forbidden:
        'Read environment variables only at config/build boundaries, not inside browser runtime modules.',
    },
    schema: [],
  },
  create(context) {
    const text = context.sourceCode?.text
    if (typeof text === 'string' && !text.includes('process') && !text.includes('\\u')) {
      return {}
    }
    return {
      MemberExpression(node) {
        if (
          node.object?.type === 'Identifier' &&
          node.object.name === 'process' &&
          !node.computed &&
          node.property?.type === 'Identifier' &&
          node.property.name === 'env'
        ) {
          context.report({ node, messageId: 'forbidden' })
        }
      },
    }
  },
}

const tlsEnvKey = ['NODE', 'TLS', 'REJECT', 'UNAUTHORIZED'].join('_')

const noTlsDisable = {
  meta: {
    type: 'problem',
    messages: {
      forbidden: 'Never disable TLS certificate verification.',
    },
    schema: [],
  },
  create(context) {
    const text = context.sourceCode?.text
    if (
      typeof text === 'string' &&
      !text.includes('rejectUnauthorized') &&
      !text.includes(tlsEnvKey) &&
      !text.includes('\\u') &&
      !text.includes('\\x')
    ) {
      return {}
    }
    return {
      Property(node) {
        if (
          !node.computed &&
          keyName(node.key) === 'rejectUnauthorized' &&
          node.value?.type === 'Literal' &&
          node.value.value === false
        ) {
          context.report({ node, messageId: 'forbidden' })
        }
      },
      Identifier(node) {
        if (node.name === tlsEnvKey) {
          context.report({ node, messageId: 'forbidden' })
        }
      },
      Literal(node) {
        if (typeof node.value === 'string' && node.value.includes(tlsEnvKey)) {
          context.report({ node, messageId: 'forbidden' })
        }
      },
    }
  },
}

const operatorCopyHygiene = {
  meta: {
    type: 'problem',
    messages: {
      asciiEllipsis: 'Use the Unicode ellipsis character (…) instead of three periods (...).',
      genericError:
        'Avoid generic error copy ("Something went wrong", "Invalid input"); explain what happened and what to do next.',
      vagueButton:
        'Avoid vague button labels ("OK", "Proceed", "Execute", "Yes"); name the specific action.',
    },
    schema: [],
  },
  create(context) {
    function checkCopy(node, text) {
      const trimmed = text.trim()
      if (!trimmed) {
        return
      }
      if (trimmed.includes('...')) {
        context.report({ node, messageId: 'asciiEllipsis' })
      }
      if (genericErrorCopy.test(trimmed)) {
        context.report({ node, messageId: 'genericError' })
      }
    }

    return {
      JSXOpeningElement(node) {
        for (const attr of node.attributes) {
          if (attr.type !== 'JSXAttribute' || attr.name?.type !== 'JSXIdentifier') {
            continue
          }
          if (!copyPropNames.has(attr.name.name)) {
            continue
          }
          const text = staticString(attr.value)
          if (text !== null) {
            checkCopy(attr, text)
          }
        }
      },
      JSXElement(node) {
        const name = node.openingElement?.name
        if (name?.type !== 'JSXIdentifier' || name.name !== 'button') {
          return
        }
        const texts = node.children
          .filter((child) => child.type === 'JSXText')
          .map((child) => child.value.trim())
          .filter(Boolean)
        if (texts.length === 1 && vagueButtonLabels.has(texts[0].toLowerCase())) {
          context.report({ node, messageId: 'vagueButton' })
        }
      },
      JSXText(node) {
        checkCopy(node, node.value)
      },
    }
  },
}

function isDisplayNoneProp(prop) {
  return (
    prop.type === 'Property' &&
    !prop.computed &&
    keyName(prop.key) === 'display' &&
    prop.value?.type === 'Literal' &&
    prop.value.value === 'none'
  )
}

function getCssObjectArg(init) {
  if (init?.type !== 'CallExpression' || init.callee?.name !== 'css') {
    return null
  }
  const arg = init.arguments?.[0]
  return arg?.type === 'ObjectExpression' ? arg : null
}

const noHiddenFileInput = {
  meta: {
    type: 'problem',
    messages: {
      forbidden:
        "Do not hide file inputs with display: 'none'; use an sr-only accessible class so keyboard Tab focus still reaches the control.",
    },
    schema: [],
  },
  create(context) {
    const text = context.sourceCode?.text
    if (typeof text === 'string' && !/fileinput/i.test(text)) {
      return {}
    }
    return {
      VariableDeclarator(node) {
        if (node.id?.type !== 'Identifier' || !/fileinput/i.test(node.id.name)) {
          return
        }
        const arg = getCssObjectArg(node.init)
        if (!arg) {
          return
        }
        for (const prop of arg.properties) {
          if (isDisplayNoneProp(prop)) {
            context.report({ node: prop, messageId: 'forbidden' })
          }
        }
      },
    }
  },
}

const fetchMethodPattern =
  /^(?:get|list|load|fetch|invoke|callAISService|discover|search|query|read)/
const promiseChainMethods = new Set(['catch', 'then', 'finally'])

function isFetchMemberCallee(callee) {
  if (callee.computed) {
    return false
  }
  const prop = keyName(callee.property)
  if (typeof prop !== 'string') {
    return false
  }
  return promiseChainMethods.has(prop)
    ? isFetchLikeCall(callee.object)
    : fetchMethodPattern.test(prop)
}

function isFetchLikeCall(node) {
  if (!node) {
    return false
  }
  if (node.type === 'ConditionalExpression') {
    return isFetchLikeCall(node.consequent) || isFetchLikeCall(node.alternate)
  }
  if (node.type !== 'CallExpression') {
    return false
  }
  const callee = node.callee
  if (callee?.type === 'MemberExpression') {
    return isFetchMemberCallee(callee)
  }
  return callee?.type === 'Identifier' && fetchMethodPattern.test(callee.name)
}

function isPromiseAllCall(node) {
  const callee = node.callee
  return (
    callee?.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object?.type === 'Identifier' &&
    callee.object.name === 'Promise' &&
    keyName(callee.property) === 'all'
  )
}

const noBlockingMultiFetchInUi = {
  meta: {
    type: 'problem',
    messages: {
      blockingMultiFetch:
        'Avoid blocking UI paint with Promise.all(...) across multiple fetches in .tsx components. Load the primary resource via createResourceCache and hydrate secondary metadata in the background.',
    },
    schema: [],
  },
  create(context) {
    const text = context.sourceCode?.text
    if (typeof text === 'string' && !text.includes('Promise')) {
      return {}
    }
    return {
      CallExpression(node) {
        if (!isPromiseAllCall(node)) {
          return
        }
        const firstArg = node.arguments?.[0]
        if (firstArg?.type !== 'ArrayExpression') {
          return
        }
        const fetchCount = firstArg.elements.filter((el) => isFetchLikeCall(el)).length
        if (fetchCount >= 2) {
          context.report({ node, messageId: 'blockingMultiFetch' })
        }
      },
    }
  },
}

const loadingNamePattern = /^(?:loading[A-Z]|isLoading)/

function isLoadingExpr(node) {
  if (!node) {
    return false
  }
  if (node.type === 'Identifier') {
    return loadingNamePattern.test(node.name)
  }
  if (node.type === 'MemberExpression' && !node.computed) {
    const prop = keyName(node.property)
    return typeof prop === 'string' && loadingNamePattern.test(prop)
  }
  return false
}

function containsLoadingTernary(node) {
  if (!node) {
    return false
  }
  if (node.type === 'ConditionalExpression') {
    return isLoadingExpr(node.test)
  }
  if (node.type === 'JSXExpressionContainer') {
    return containsLoadingTernary(node.expression)
  }
  if (node.type === 'JSXElement' && Array.isArray(node.children)) {
    return node.children.some((child) => containsLoadingTernary(child))
  }
  return false
}

const noHiddenLoadingInEmptyBranch = {
  meta: {
    type: 'problem',
    messages: {
      hiddenLoading:
        'Loading state is only shown in the empty branch, leaving already-loaded panels frozen with no feedback while switching. Add aria-busy or an inline loading indicator on the populated pane.',
    },
    schema: [],
  },
  create(context) {
    let hasAriaBusy = false
    const suspectNodes = []
    return {
      JSXAttribute(node) {
        if (node.name?.type === 'JSXIdentifier' && node.name.name === 'aria-busy') {
          hasAriaBusy = true
        }
      },
      ConditionalExpression(node) {
        if (!isLoadingExpr(node.test) && containsLoadingTernary(node.alternate)) {
          suspectNodes.push(node)
        }
      },
      'Program:exit'() {
        if (hasAriaBusy) {
          return
        }
        for (const node of suspectNodes) {
          context.report({ node, messageId: 'hiddenLoading' })
        }
      },
    }
  },
}

function getInputTypeValue(attributes) {
  if (!Array.isArray(attributes)) {
    return 'text'
  }
  for (const attr of attributes) {
    if (
      attr.type === 'JSXAttribute' &&
      attr.name?.type === 'JSXIdentifier' &&
      attr.name.name === 'type'
    ) {
      return staticString(attr.value) ?? 'text'
    }
  }
  return 'text'
}

const noRawNativeControls = {
  meta: {
    type: 'problem',
    messages: {
      rawSelect:
        'Use <Select> or <SelectField> from @tamesystems/rondo-ui instead of a raw <select> element.',
      rawDialog:
        'Use <ModalDialog> or <DetailDrawer> from @tamesystems/rondo-ui instead of a raw <dialog> element.',
      rawDateInput:
        'Use <DateField> from @tamesystems/rondo-ui instead of a raw <input type="date"> so JDE date formats and locales are honored.',
      rawCheckboxInput:
        'Use <Checkbox> or <SwitchField> from @tamesystems/rondo-ui instead of a raw <input type="checkbox">.',
      rawInput:
        'Use <TextInput> or <TextField> from @tamesystems/rondo-ui instead of a raw <input> element (only type="file" dropzones may use a native <input>).',
    },
    schema: [],
  },
  create(context) {
    const text = context.sourceCode?.text
    if (
      typeof text === 'string' &&
      !text.includes('<select') &&
      !text.includes('<dialog') &&
      !text.includes('<input')
    ) {
      return {}
    }
    return {
      JSXOpeningElement(node) {
        if (node.name?.type !== 'JSXIdentifier') {
          return
        }
        const tag = node.name.name
        if (tag === 'select') {
          context.report({ node, messageId: 'rawSelect' })
          return
        }
        if (tag === 'dialog') {
          context.report({ node, messageId: 'rawDialog' })
          return
        }
        if (tag !== 'input') {
          return
        }
        const inputType = getInputTypeValue(node.attributes).toLowerCase()
        if (inputType === 'file') {
          return
        }
        if (inputType === 'date' || inputType === 'datetime-local') {
          context.report({ node, messageId: 'rawDateInput' })
          return
        }
        if (inputType === 'checkbox') {
          context.report({ node, messageId: 'rawCheckboxInput' })
          return
        }
        context.report({ node, messageId: 'rawInput' })
      },
    }
  },
}

function findJsxAttr(attributes, attrName) {
  if (!Array.isArray(attributes)) {
    return null
  }
  for (const attr of attributes) {
    if (
      attr.type === 'JSXAttribute' &&
      attr.name?.type === 'JSXIdentifier' &&
      attr.name.name === attrName
    ) {
      return attr
    }
  }
  return null
}

const noAdhocToggleOrTab = {
  meta: {
    type: 'problem',
    messages: {
      adhocToggle:
        'Use <ToggleButton> from @tamesystems/rondo-ui for pressed controls (or <Button ariaExpanded={...}> for pane disclosures) instead of a raw <button aria-pressed>.',
      adhocTab:
        'Use <SegmentedControl role="tablist"> from @tamesystems/rondo-ui for tabs (for WAI-ARIA arrow-key navigation and tabpanel linkage) instead of a raw <button role="tab">.',
    },
    schema: [],
  },
  create(context) {
    const text = context.sourceCode?.text
    if (typeof text === 'string' && !text.includes('<button')) {
      return {}
    }
    return {
      JSXOpeningElement(node) {
        if (node.name?.type !== 'JSXIdentifier' || node.name.name !== 'button') {
          return
        }
        const roleAttr = findJsxAttr(node.attributes, 'role')
        if (roleAttr && staticString(roleAttr.value) === 'tab') {
          context.report({ node, messageId: 'adhocTab' })
          return
        }
        if (findJsxAttr(node.attributes, 'aria-pressed')) {
          context.report({ node, messageId: 'adhocToggle' })
        }
      },
    }
  },
}

export default {
  meta: { name: 'e1-rules' },
  rules: {
    'no-process-env': noProcessEnv,
    'no-tls-disable': noTlsDisable,
    'operator-copy-hygiene': operatorCopyHygiene,
    'no-hidden-file-input': noHiddenFileInput,
    'no-blocking-multi-fetch-in-ui': noBlockingMultiFetchInUi,
    'no-hidden-loading-in-empty-branch': noHiddenLoadingInEmptyBranch,
    'no-raw-native-controls': noRawNativeControls,
    'no-adhoc-toggle-or-tab': noAdhocToggleOrTab,
  },
}

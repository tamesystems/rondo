// Custom Oxlint rules for Rondo Classic Pages and handheld targets:
// - e1-rules/no-process-env: keep env reads at config/build boundaries, never in browser runtime code.
// - e1-rules/no-tls-disable: never disable TLS verification in production or tooling code.
// - e1-rules/operator-copy-hygiene: enforce specific button labels, Unicode ellipsis, and actionable errors.
// - e1-rules/no-hidden-file-input: never hide file upload inputs with `display: 'none'` (breaks keyboard focus).
// - e1-rules/no-raw-hex-colors: route UI package colors through Kento DTCG tokens, never raw hex literals.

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

const hexColorLiteral = /#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})\b/i

const noRawHexColors = {
  meta: {
    type: 'problem',
    messages: {
      forbidden:
        'Do not hardcode raw hex colors in UI primitives or themes; declare the token in packages/rondo-ui/tokens/ and compile via Kento (`pnpm run theme:generate`).',
    },
    schema: [],
  },
  create(context) {
    return {
      Literal(node) {
        if (typeof node.value !== 'string') {
          return
        }
        if (node.value.includes('data:image/svg+xml')) {
          return
        }
        if (hexColorLiteral.test(node.value)) {
          context.report({ node, messageId: 'forbidden' })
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
    'no-raw-hex-colors': noRawHexColors,
  },
}

// Gets text that is somewhere else, such as a scene that someone shares

const PATIENCE = 15000

export function direct(link) {
  // Get where only the text is. What GitHub shows has a whole page around it, and cannot be read from here.

  const url = URL.canParse(link) ? new URL(link) : null
  if (!['http:', 'https:'].includes(url?.protocol)) {
    throw new Error('This is not a link, it should start with https://.')
  }
  const [user, name, kind, ...rest] = url.pathname.split('/').filter(Boolean)
  if (url.hostname === 'gist.github.com' && name) {
    return `https://gist.githubusercontent.com/${[user, name, 'raw', ...kind === 'raw' ? rest : []].join('/')}`
  }
  if (url.hostname === 'github.com' && ['blob', 'raw'].includes(kind)) {
    return `https://raw.githubusercontent.com/${[user, name, ...rest].join('/')}`
  }
  return url.href
}

async function get(url) {
  // Nobody has to know who is asking, or from where
  const response = await fetch(url, {
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(PATIENCE)
  })
  return [response.ok, response.status, await response.text()]
}

export async function readLink(link) {
  // Get the text behind a link

  const [found, status, text] = await get(direct(link)).catch(e => {
    // Browsers don't tell why, only that it took too long
    throw new Error(
      e.name === 'TimeoutError' ? 'It takes too long to answer.' :
        'It could not be read. It may not be there, or that site does not let other pages read it.',
      {cause: e}
    )
  })
  if (!found) {
    throw new Error(status === 404 ? 'There is nothing at this link.' : `It could not be read, the answer was ${status}.`)
  }
  return text
}

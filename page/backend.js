// Asks the server for everything that has to do with color math and files. Without a server, there is another one of these
// in its place, which has to have the same functions.

async function post(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: {'X-Explorer': '1'},
    body: body instanceof Blob ? body : JSON.stringify(body)
  })
  if (!response.ok) {
    throw new Error((await response.json()).error)
  }
  return response
}

// Get what the page starts with
export const begins = async () => (await fetch('/info')).json()

export const ask = async (path, body) => (await post(path, body)).json()

// Ask for something that is made of a lot of numbers
export const numbers = async (path, body) => new Float32Array(await (await post(path, body)).arrayBuffer())

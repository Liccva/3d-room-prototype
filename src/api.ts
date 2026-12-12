export class ApiError extends Error {
  public status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options)
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const message = typeof body?.detail === 'string'
      ? body.detail
      : 'Не удалось выполнить запрос. Попробуйте ещё раз.'
    throw new ApiError(message, response.status)
  }
  return response.status === 204 ? undefined as T : response.json()
}

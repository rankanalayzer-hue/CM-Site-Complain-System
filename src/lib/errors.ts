export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const forbidden = (msg = "You do not have permission to do this.") => new AppError(403, msg);
export const notFound = (msg = "Not found.") => new AppError(404, msg);
export const badRequest = (msg: string) => new AppError(400, msg);

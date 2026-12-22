/**
 * Errors from pure AWS Textract → openparser@1 conversion (no transport).
 */
export class AwsTextractAdapterError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable = false) {
    super(message);
    this.name = 'AwsTextractAdapterError';
    this.retryable = retryable;
  }
}

/** HTTP/SDK client and option validation errors for AWS Textract. */
export class AwsTextractError extends Error {
  readonly retryable: boolean;
  /** The operation completed but its result could not be verified. */
  readonly dispatchAmbiguous: boolean;
  readonly providerCode?: string;
  /** Textract refused the document itself (format, corruption, size), so a retry cannot help. */
  readonly inputRejected: boolean;

  constructor(
    message: string,
    options?: {
      retryable?: boolean;
      dispatchAmbiguous?: boolean;
      providerCode?: string;
      inputRejected?: boolean;
      cause?: unknown;
    }
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AwsTextractError';
    this.retryable = options?.retryable ?? false;
    this.dispatchAmbiguous = options?.dispatchAmbiguous ?? false;
    this.providerCode = options?.providerCode;
    this.inputRejected = options?.inputRejected ?? false;
  }
}

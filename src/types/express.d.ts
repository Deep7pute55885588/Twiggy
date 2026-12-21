declare global {
  namespace Express {
    interface Request {
      userAuth?: {
        userId: string;
        tokenId: string;
      };
    }
  }
}

export {};

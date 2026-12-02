export type Status = "ACTIVE" | "DISABLED";
export interface Category {
  id: string;
  code: string;
  name: string;
  description: string | null;
  status: Status;
  created_at: string;
  updated_at: string;
}
export interface Product extends Category {
  category_id: string | null;
}
export interface Page<T> {
  data: T[];
  limit: number;
  offset: number;
}
export interface Identity {
  id: string;
  login: string;
  display_name: string;
  role: string;
}
export interface Session {
  token: string;
  tokenType: "Bearer";
  expiresAt: string;
}
export interface CategoryInput {
  code?: string;
  name: string;
  description: string | null;
  status: Status;
}

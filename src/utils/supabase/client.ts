import { createBrowserClient } from "@supabase/ssr";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

// For Client Components (browser). Only the publishable key is ever shipped to the browser.
export const createClient = () => createBrowserClient(supabaseUrl!, supabaseKey!);

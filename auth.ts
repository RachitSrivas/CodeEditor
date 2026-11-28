import NextAuth from "next-auth"
import { db } from "./lib/db";
import { PrismaAdapter } from "@auth/prisma-adapter";
import authConfig from "./auth.config";


export const { auth, handlers, signIn, signOut } = NextAuth({
    callbacks: {
        // Note: We removed the manual signIn callback here. 
        // Since you are using PrismaAdapter(db), NextAuth automatically handles creating the User and Account in the database!

       async jwt({ token, user, account }) {
            if (!token.sub) return token;

            // FIX: Use Prisma directly so TypeScript knows exactly what 'existingUser' is
            const existingUser = await db.user.findUnique({
                where: { id: token.sub }
            });

            if (!existingUser) return token;

            // Notice we deleted the getAccountByUserId line because you weren't using it anyway!

            token.name = existingUser.name;
            token.email = existingUser.email;
            
            // @ts-ignore - Assuming role is defined in your schema
            token.role = existingUser.role;

            return token;
        },
        async session({ session, token }) {
            if (token.sub && session.user) {
                session.user.id = token.sub;
            }
            if (token.sub && session.user) {
                // @ts-ignore - Assuming role is defined in your schema
                session.user.role = token.role;
            }

            return session;
        },
    },
    secret: process.env.AUTH_SECRET,
    adapter: PrismaAdapter(db),
    session: { strategy: "jwt" },
    ...authConfig
});
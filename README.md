# Chatty — Next.js + MySQL Real-Time Chat App

Chatty is a WhatsApp-style real-time chat web app with black/green branding, light mode, dark mode, MySQL database, JWT authentication, and Socket.IO messaging.

## Stack

- Frontend: Next.js, TypeScript, Tailwind CSS
- Backend: Node.js, Express, TypeScript
- Real-time: Socket.IO
- Database: MySQL
- ORM: Prisma
- Auth: JWT + bcrypt

## Main Features Included

- Register and login
- JWT authentication
- WhatsApp-style chat dashboard
- Black + green UI
- Light mode and dark mode
- Search users
- Start one-to-one chat
- Real-time message sending
- Message history from MySQL
- Online/offline status
- Last seen support
- Typing indicator
- Unread count in schema
- Seen receipt support in schema/API/socket
- Edit message API/socket
- Delete for everyone API/socket
- Group chat API structure
- Pin chat API
- Archive chat API
- Block/unblock user API
- Reactions database/API structure

## Folder Structure

```txt
chatty/
├── backend/
│   ├── prisma/
│   │   └── schema.prisma
│   ├── src/
│   │   ├── controllers/
│   │   │   ├── auth.controller.ts
│   │   │   ├── chat.controller.ts
│   │   │   ├── message.controller.ts
│   │   │   └── user.controller.ts
│   │   ├── middleware/
│   │   │   ├── auth.ts
│   │   │   └── errorHandler.ts
│   │   ├── routes/
│   │   │   ├── auth.routes.ts
│   │   │   ├── chat.routes.ts
│   │   │   ├── message.routes.ts
│   │   │   └── user.routes.ts
│   │   ├── services/
│   │   │   ├── chat.service.ts
│   │   │   └── message.service.ts
│   │   ├── socket/
│   │   │   └── index.ts
│   │   ├── types/
│   │   │   └── express.d.ts
│   │   ├── utils/
│   │   │   └── jwt.ts
│   │   ├── app.ts
│   │   ├── config.ts
│   │   ├── prisma.ts
│   │   └── server.ts
│   ├── .env.example
│   ├── package.json
│   └── tsconfig.json
│
├── frontend/
│   ├── src/
│   │   ├── app/
│   │   │   ├── (auth)/login/page.tsx
│   │   │   ├── (auth)/register/page.tsx
│   │   │   ├── (main)/chat/page.tsx
│   │   │   ├── globals.css
│   │   │   ├── layout.tsx
│   │   │   └── page.tsx
│   │   ├── components/
│   │   │   ├── chat/
│   │   │   │   ├── ChatLayout.tsx
│   │   │   │   ├── ChatSidebar.tsx
│   │   │   │   ├── ChatWindow.tsx
│   │   │   │   └── MessageBubble.tsx
│   │   │   └── common/Avatar.tsx
│   │   ├── contexts/
│   │   │   ├── AuthContext.tsx
│   │   │   ├── SocketContext.tsx
│   │   │   └── ThemeContext.tsx
│   │   └── lib/
│   │       ├── api.ts
│   │       ├── chat.ts
│   │       └── types.ts
│   ├── .env.example
│   ├── package.json
│   ├── postcss.config.mjs
│   ├── next.config.ts
│   └── tsconfig.json
│
└── database/
    └── init.sql
```

## Step 1 — Create MySQL Database

Open MySQL terminal or phpMyAdmin SQL tab and run:

```sql
CREATE DATABASE IF NOT EXISTS chatty_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'chatty_user'@'localhost' IDENTIFIED BY 'chatty_password';
GRANT ALL PRIVILEGES ON chatty_db.* TO 'chatty_user'@'localhost';
FLUSH PRIVILEGES;
```

If you use XAMPP and root has no password, you can also use this DATABASE_URL:

```env
DATABASE_URL="mysql://root:@localhost:3306/chatty_db"
```

## Step 2 — Setup Backend

```bash
cd backend
cp .env.example .env
npm install
npx prisma generate
npx prisma migrate dev --name init
npm run dev
```

Backend runs on:

```txt
http://localhost:5000
```

Health check:

```txt
http://localhost:5000/health
```

## Step 3 — Setup Frontend

Open a second terminal:

```bash
cd frontend
cp .env.example .env.local
npm install
npm run dev
```

Frontend runs on:

```txt
http://localhost:3000
```

## Step 4 — Test Chat

1. Register user 1 in one browser.
2. Register user 2 in another browser or incognito window.
3. Search user 2 from user 1 account.
4. Start chat.
5. Send messages.
6. Check real-time messages and online status.

## Useful Backend Routes

```txt
POST   /api/auth/register
POST   /api/auth/login
GET    /api/auth/me
GET    /api/users/search?q=name
PATCH  /api/users/profile
POST   /api/users/block/:userId
DELETE /api/users/block/:userId
GET    /api/chats
POST   /api/chats/direct
POST   /api/chats/group
PATCH  /api/chats/:chatId/pin
PATCH  /api/chats/:chatId/archive
GET    /api/messages/:chatId
POST   /api/messages
POST   /api/messages/:chatId/seen
PUT    /api/messages/:messageId
DELETE /api/messages/:messageId/everyone
POST   /api/messages/:messageId/reactions
```

## Socket.IO Events

```txt
join_chat
send_message
receive_message
typing
stop_typing
mark_seen
message_seen
edit_message
message_edited
delete_message_everyone
message_deleted
user_online
user_offline
chat_updated
```

## Next Features To Add

- Image upload with Cloudinary
- Voice message upload
- Emoji picker package
- Push notifications
- Full group chat UI modal
- Message reply UI
- Message reactions UI
- Media gallery panel
- Mobile app using React Native

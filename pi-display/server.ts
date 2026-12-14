import display from "./display.html";

const server = Bun.serve({
  hostname: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3002),
  routes: { "/": display },
  development: {
    hmr: process.env.NODE_ENV !== "production",
    console: process.env.NODE_ENV !== "production",
  },
});

console.log(`vragendisplay: ${server.url}`);

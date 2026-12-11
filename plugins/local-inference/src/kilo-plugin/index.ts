import { createContextSync } from "./context-sync";

const server = async () => ({
	"chat.params": createContextSync({
		fetch: (url, init) => fetch(url, init),
		// Set on the Kilo server by kilo.local-inference's AI provider contribution.
		apiKey: process.env.ANACONDA_LOCAL_LLAMA_API_KEY,
	}),
});

export default { id: "anaconda-desktop-local-context", server };

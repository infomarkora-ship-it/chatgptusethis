/** In-memory adapter for local simulation and tests. */
export class MockAdapter {
    sent = [];
    failNext = null;
    normalize(raw) { return Array.isArray(raw) ? raw : []; }
    maybeFail() { if (this.failNext) {
        const e = this.failNext;
        this.failNext = null;
        throw e;
    } }
    async sendDm(_c, to, text) { this.maybeFail(); this.sent.push({ kind: 'dm', to, text }); return { messageId: `mock-${this.sent.length}` }; }
    async replyToComment(_c, to, text) { this.maybeFail(); this.sent.push({ kind: 'public', to, text }); }
    async sendPrivateReply(_c, to, text) { this.maybeFail(); this.sent.push({ kind: 'private', to, text }); return { messageId: `mock-${this.sent.length}` }; }
}

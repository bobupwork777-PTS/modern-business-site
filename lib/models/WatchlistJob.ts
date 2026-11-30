import mongoose, { Schema } from 'mongoose';
const money = new Schema({ displayValue: String, currency: String }, { _id: false });
const schema = new Schema({
  upworkJobId: { type: String, required: true, unique: true },
  ciphertext: String, title: { type: String, required: true }, description: String, url: String,
  skills: { type: [String], default: [] }, skillGroups: { type: [String], default: [] },
  jobType: String, amount: money, hourlyBudgetMin: money, hourlyBudgetMax: money,
  totalApplicants: Number, client: Schema.Types.Mixed,
  publishedDateTime: Date, firstSeenAt: { type: Date, default: Date.now }, lastSyncedAt: Date
}, { timestamps: true, collection: 'watchlist_jobs' });
schema.index({ publishedDateTime: -1, _id: -1 });
schema.index({ skillGroups: 1, publishedDateTime: -1 });
export default mongoose.models.WatchlistJob || mongoose.model('WatchlistJob', schema);

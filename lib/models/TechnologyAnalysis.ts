// import mongoose, { Schema } from 'mongoose';
// const schema = new Schema({
//  technology:{type:String,required:true}, analysisDate:{type:String,required:true},
//  totalJobs:{type:Number,required:true}, averageHourly:{type:Number,default:null}, averageFixed:{type:Number,default:null},
//  categories:[{_id:false,name:String,jobIds:[String],jobCount:Number,percentage:Number}],
//  sourceHash:{type:String,required:true}, model:String, analyzedAt:Date
// },{timestamps:true});
// schema.index({technology:1,analysisDate:1},{unique:true});
// export default mongoose.models.TechnologyAnalysis || mongoose.model('TechnologyAnalysis',schema);


import mongoose, { Schema } from 'mongoose';
const schema = new Schema({
 technology:{type:String,required:true}, analysisDate:{type:String,required:true},
 totalJobs:{type:Number,required:true}, averageHourly:{type:Number,default:null}, averageFixed:{type:Number,default:null},
 categories:[{_id:false,name:String,jobIds:[String],jobCount:Number,percentage:Number}],
 sourceHash:{type:String,required:true}, model:String, analyzedAt:Date
},{timestamps:true});
schema.index({technology:1,analysisDate:1},{unique:true});
export default mongoose.models.TechnologyAnalysis || mongoose.model('TechnologyAnalysis',schema);

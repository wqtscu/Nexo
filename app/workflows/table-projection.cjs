'use strict';

const {object,own,requireThat}=require('./contract.cjs');

function projectTable(value, columns) {
    requireThat(object(value)&&Array.isArray(columns)&&columns.length>0&&columns.length<=24,
        '结构化工具结果需要指定相同长度的数值列');
    const names=new Set();
    const series=columns.map(({name,path,component})=>{
        requireThat(typeof name==='string'&&name===name.trim()&&name.length>0&&name.length<=100&&
            !/[\p{Cc}\p{Cf}]/u.test(name)&&!names.has(name), '投影列名须清晰且唯一');
        names.add(name);
        requireThat(Array.isArray(path)&&path.length>0&&path.length<=8, '请指定结果中的列路径');
        let column=value;
        for(const key of path){
            requireThat(object(column)&&typeof key==='string'&&own(column,key),'结果中没有指定列');
            column=column[key];
        }
        requireThat(Array.isArray(column)&&column.length>0&&column.length<=100000,'请选择有效的结果列数组');
        if(component!==undefined){
            requireThat(Number.isSafeInteger(component)&&component>=0&&component<24&&
                column.every(row=>Array.isArray(row)&&own(row,component)), '至少一行缺少所选分量');
            column=column.map(tuple=>tuple[component]);
        }
        requireThat(column.every(cell=>cell===null||Number.isFinite(cell)), '请选择数值列，缺测值可保留为空白');
        return column;
    });
    const rows=series[0].length;
    requireThat(series.every(column=>column.length===rows),'结果列的长度不同，无法一一对应源行');
    // The ordinary CSV reader skips empty records, so keep the source row
    // number when every selected series is missing at the same position.
    if(series[0].some((cell,index)=>cell===null&&series.every(column=>column[index]===null))){
        let rowName='workflow_source_row';
        while(names.has(rowName))rowName+='_';
        names.add(rowName);
        series.push(Array.from({length:rows},(_,index)=>index+1));
    }
    const quote=name=>'"'+name.replaceAll('"','""')+'"';
    const records=[Array.from(names,quote).join(',')];
    for(let index=0;index<rows;index++)records.push(series.map(column=>column[index]).join(','));
    return {name:'workflow-projection.csv',base64:Buffer.from(records.join('\n')+'\n').toString('base64')};
}

module.exports={projectTable};
